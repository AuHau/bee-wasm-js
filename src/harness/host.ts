/**
 * The node side of the host calls, in memory.
 *
 * `MemoryHost` stands in for what bee does in `pkg/api/host.go`: it stores and
 * retrieves content-addressed chunks, splits and joins data of arbitrary length,
 * and enforces the rules a module can actually observe — one upload session and
 * therefore one batch per execution, and uploads that survive only a clean run.
 *
 * What it deliberately does not reproduce is Swarm's addressing. References here
 * are SHA-256 digests, not BMT references: a reference produced locally will not
 * resolve on a real node. Pass `address` to plug in a real implementation.
 */

import { createHash } from "node:crypto";

import { ADDRESS_LENGTH, MAX_CHUNK_LENGTH, toHex } from "../types.ts";

/** Bytes of payload one chunk carries, span excluded. */
export const CHUNK_PAYLOAD_SIZE = 4096;

/** Size of the span prefix a chunk carries. */
export const SPAN_SIZE = 8;

/** References an intermediate chunk packs, at 32 bytes each. */
export const BRANCHES = CHUNK_PAYLOAD_SIZE / ADDRESS_LENGTH;

/**
 * Why the node refused a call. These are the only failures a module observes;
 * anything else a host throws is a node-local failure and ends the execution as
 * `host-error`, exactly as bee refuses to launder infrastructure faults into
 * program verdicts.
 */
export type RefusalCode = "not-found" | "denied" | "invalid" | "too-large";

/** A guest-visible refusal. */
export class HostRefusal extends Error {
  readonly refusal: RefusalCode;

  constructor(refusal: RefusalCode, message?: string) {
    super(message ?? `swarm host refused the call: ${refusal}`);
    this.name = "HostRefusal";
    this.refusal = refusal;
  }
}

/** Serves the calls a running module makes back into the node. */
export interface SwarmHost {
  /** Reassembles data of arbitrary length. */
  bytesGet(address: Uint8Array): Uint8Array;
  /** Splits data of arbitrary length, returning the root reference. */
  bytesPut(batchId: Uint8Array, data: Uint8Array): Uint8Array;
  /** Retrieves one chunk verbatim, span included. */
  chunkGet(address: Uint8Array): Uint8Array;
  /** Stores one chunk verbatim, span included. */
  chunkPut(batchId: Uint8Array, data: Uint8Array): Uint8Array;
  /** Called once the execution ends: true commits its uploads, false drops them. */
  commit?(ok: boolean): void;
}

export interface MemoryHostOptions {
  /**
   * Batch ids (hex) the node considers usable. When omitted any non-zero
   * 32-byte id is accepted, which is the friendlier default for tests.
   */
  batches?: string[];
  /** Content addressing. Default is SHA-256, which is not Swarm's BMT. */
  address?: (chunk: Uint8Array) => Uint8Array;
}

/** An in-memory Swarm, good enough to run and test a module against. */
export class MemoryHost implements SwarmHost {
  /** Committed chunks, keyed by hex address. */
  readonly store = new Map<string, Uint8Array>();
  /** Chunks this execution uploaded, held until it succeeds. */
  readonly pending = new Map<string, Uint8Array>();

  private readonly batches: Set<string> | undefined;
  private readonly addressOf: (chunk: Uint8Array) => Uint8Array;
  private sessionBatch: string | undefined;

  constructor(options: MemoryHostOptions = {}) {
    this.batches = options.batches
      ? new Set(options.batches.map((batch) => batch.replace(/^0x/, "").toLowerCase()))
      : undefined;
    this.addressOf =
      options.address ??
      ((chunk) => new Uint8Array(createHash("sha256").update(chunk).digest()));
  }

  // -- seeding ------------------------------------------------------------

  /** Stores data of arbitrary length, returning its reference. */
  seedBytes(data: Uint8Array | string): Uint8Array {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    return this.split(new Uint8Array(bytes), this.store);
  }

  /** Stores one chunk verbatim (span included), returning its address. */
  seedChunk(chunk: Uint8Array): Uint8Array {
    const address = this.addressOf(chunk);
    this.store.set(toHex(address), chunk);
    return address;
  }

  /** Reads a committed chunk. */
  chunk(address: Uint8Array | string): Uint8Array | undefined {
    return this.store.get(typeof address === "string" ? address : toHex(address));
  }

  /** Reassembles committed data, for asserting on what a module uploaded. */
  bytes(address: Uint8Array | string): Uint8Array | undefined {
    const hex = typeof address === "string" ? address : toHex(address);
    if (!this.store.has(hex)) return undefined;
    return this.join(hex, this.store);
  }

  // -- SwarmHost ----------------------------------------------------------

  bytesGet(address: Uint8Array): Uint8Array {
    return this.join(toHex(address), this.store);
  }

  chunkGet(address: Uint8Array): Uint8Array {
    const chunk = this.store.get(toHex(address));
    if (!chunk) throw new HostRefusal("not-found");
    return chunk;
  }

  bytesPut(batchId: Uint8Array, data: Uint8Array): Uint8Array {
    this.useBatch(batchId);
    return this.split(data, this.pending);
  }

  chunkPut(batchId: Uint8Array, data: Uint8Array): Uint8Array {
    this.useBatch(batchId);
    if (data.length < SPAN_SIZE || data.length > MAX_CHUNK_LENGTH) {
      // Malformed chunk bytes are the guest's mistake, not the node's.
      throw new HostRefusal("invalid", "chunk data must be a span plus at most 4096 bytes");
    }
    const address = this.addressOf(data);
    this.pending.set(toHex(address), data);
    return address;
  }

  commit(ok: boolean): void {
    if (ok) {
      for (const [address, chunk] of this.pending) this.store.set(address, chunk);
    }
    this.pending.clear();
    this.sessionBatch = undefined;
  }

  // -- internals ----------------------------------------------------------

  /**
   * Resolves the batch exactly as an upload session does: the first put fixes
   * the batch for the whole execution and any other id is refused.
   */
  private useBatch(batchId: Uint8Array): void {
    if (batchId.length !== ADDRESS_LENGTH) throw new HostRefusal("invalid");
    const hex = toHex(batchId);
    if (batchId.every((byte) => byte === 0)) {
      throw new HostRefusal("denied", "batch id is empty");
    }
    if (this.batches && !this.batches.has(hex)) {
      throw new HostRefusal("denied", `batch ${hex} is not usable`);
    }
    if (this.sessionBatch && this.sessionBatch !== hex) {
      throw new HostRefusal(
        "denied",
        "one execution gets one upload session and therefore one batch"
      );
    }
    this.sessionBatch = hex;
  }

  /** Splits data into chunks, mirroring the shape of Swarm's file structure. */
  private split(data: Uint8Array, into: Map<string, Uint8Array>): Uint8Array {
    if (data.length <= CHUNK_PAYLOAD_SIZE) {
      return this.writeChunk(data, data.length, into);
    }

    let level: Uint8Array[] = [];
    let spans: number[] = [];
    for (let offset = 0; offset < data.length; offset += CHUNK_PAYLOAD_SIZE) {
      const leaf = data.subarray(offset, offset + CHUNK_PAYLOAD_SIZE);
      level.push(this.writeChunk(leaf, leaf.length, into));
      spans.push(leaf.length);
    }

    // Pack references into intermediate chunks until one root is left.
    while (level.length > 1) {
      const next: Uint8Array[] = [];
      const nextSpans: number[] = [];
      for (let i = 0; i < level.length; i += BRANCHES) {
        const group = level.slice(i, i + BRANCHES);
        const span = spans.slice(i, i + BRANCHES).reduce((a, b) => a + b, 0);
        const payload = new Uint8Array(group.length * ADDRESS_LENGTH);
        group.forEach((reference, j) => payload.set(reference, j * ADDRESS_LENGTH));
        next.push(this.writeChunk(payload, span, into));
        nextSpans.push(span);
      }
      level = next;
      spans = nextSpans;
    }
    return level[0] as Uint8Array;
  }

  /** Writes one chunk with the given payload and span. */
  private writeChunk(payload: Uint8Array, span: number, into: Map<string, Uint8Array>): Uint8Array {
    const chunk = new Uint8Array(SPAN_SIZE + payload.length);
    new DataView(chunk.buffer).setBigUint64(0, BigInt(span), true);
    chunk.set(payload, SPAN_SIZE);
    const address = this.addressOf(chunk);
    into.set(toHex(address), chunk);
    return address;
  }

  /** Reassembles data, following intermediate chunks down to the leaves. */
  private join(hex: string, from: Map<string, Uint8Array>): Uint8Array {
    const chunk = from.get(hex);
    if (!chunk) throw new HostRefusal("not-found");
    const span = Number(new DataView(chunk.buffer, chunk.byteOffset).getBigUint64(0, true));
    const payload = chunk.subarray(SPAN_SIZE);
    if (span <= CHUNK_PAYLOAD_SIZE) return payload;

    const parts: Uint8Array[] = [];
    let total = 0;
    for (let offset = 0; offset < payload.length; offset += ADDRESS_LENGTH) {
      const part = this.join(toHex(payload.subarray(offset, offset + ADDRESS_LENGTH)), from);
      parts.push(part);
      total += part.length;
    }
    const joined = new Uint8Array(total);
    let cursor = 0;
    for (const part of parts) {
      joined.set(part, cursor);
      cursor += part.length;
    }
    return joined;
  }
}
