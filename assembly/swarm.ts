// Typed wrappers over the raw `swarm` host calls.
//
// Two conventions from the ABI are handled here so a module never has to:
//
//   - the caller provides the buffer. A read is issued once with a `hint`-sized
//     buffer and, if the payload did not fit, re-issued with the exact length
//     the host reported. A hit costs one host call, a miss two — but the bytes
//     are charged only on delivery, so a miss pays for the payload once.
//   - nothing traps. Every call reports a Code; `unwrap()` is there when a
//     module would rather die than branch.

import {
  ADDRESS_LENGTH,
  Code,
  MAX_CHUNK_LENGTH,
  codeName,
  swarm_bytes_get,
  swarm_bytes_put,
  swarm_chunk_get,
  swarm_chunk_put,
  swarm_execute,
} from "./abi";
import { abort } from "./runtime";

/** Buffer size a read tries first, before falling back to the exact length. */
export const DEFAULT_READ_HINT: i32 = 4096;

/** out[0..4) receives a length, out[8..40) receives an address. */
const out = new Uint8Array(48);

/** Outcome of a read: `swarm_bytes_get`, `swarm_chunk_get`. */
export class GetResult {
  code: Code;
  data: Uint8Array | null;
  /** Length the payload has (or would have had), as reported by the host. */
  length: u32;

  constructor(code: Code, data: Uint8Array | null, length: u32) {
    this.code = code;
    this.data = data;
    this.length = length;
  }

  get ok(): bool {
    return this.code == Code.OK;
  }

  /** The payload, or an abort naming the result code. */
  unwrap(): Uint8Array {
    if (!this.ok) abort("swarm read failed: " + codeName(this.code), null, 0, 0);
    return this.data as Uint8Array;
  }
}

/** Outcome of an upload: `swarm_bytes_put`, `swarm_chunk_put`. */
export class PutResult {
  code: Code;
  address: Uint8Array | null;

  constructor(code: Code, address: Uint8Array | null) {
    this.code = code;
    this.address = address;
  }

  get ok(): bool {
    return this.code == Code.OK;
  }

  /** The 32-byte reference, or an abort naming the result code. */
  unwrap(): Uint8Array {
    if (!this.ok) abort("swarm upload failed: " + codeName(this.code), null, 0, 0);
    return this.address as Uint8Array;
  }
}

/** Outcome of a nested execution: `swarm_execute`. */
export class ExecResult {
  code: Code;
  output: Uint8Array | null;
  /** Length the nested output has (or would have had). */
  length: u32;

  constructor(code: Code, output: Uint8Array | null, length: u32) {
    this.code = code;
    this.output = output;
    this.length = length;
  }

  get ok(): bool {
    return this.code == Code.OK;
  }

  /** The nested module's output, or an abort naming the result code. */
  unwrap(): Uint8Array {
    if (!this.ok) abort("swarm execute failed: " + codeName(this.code), null, 0, 0);
    return this.output as Uint8Array;
  }
}

/**
 * Reassembles data of arbitrary length, the way GET /bytes does.
 *
 * `hint` is the buffer size tried first. Pass 0 to probe for the length instead,
 * which is worth doing only when a payload is expected to be far larger than the
 * default hint.
 */
export function bytesGet(address: Uint8Array, hint: i32 = DEFAULT_READ_HINT): GetResult {
  if (address.length != ADDRESS_LENGTH) return new GetResult(Code.INVALID, null, 0);

  let buf = new Uint8Array(hint > 0 ? hint : 0);
  store<u32>(out.dataStart, 0);
  let code = <Code>swarm_bytes_get(address.dataStart, buf.dataStart, <u32>buf.length, out.dataStart);
  if (code == Code.BUFFER_TOO_SMALL) {
    buf = new Uint8Array(<i32>load<u32>(out.dataStart));
    code = <Code>swarm_bytes_get(address.dataStart, buf.dataStart, <u32>buf.length, out.dataStart);
  }
  const length = load<u32>(out.dataStart);
  if (code != Code.OK) return new GetResult(code, null, length);
  return new GetResult(Code.OK, buf.subarray(0, <i32>length), length);
}

/**
 * Retrieves a single chunk verbatim, the way GET /chunks/{addr} does: an 8-byte
 * span followed by up to 4096 bytes of data.
 *
 * A chunk has a known maximum, so this always fits in one host call.
 */
export function chunkGet(address: Uint8Array): GetResult {
  if (address.length != ADDRESS_LENGTH) return new GetResult(Code.INVALID, null, 0);

  const buf = new Uint8Array(MAX_CHUNK_LENGTH);
  store<u32>(out.dataStart, 0);
  const code = <Code>swarm_chunk_get(address.dataStart, buf.dataStart, <u32>buf.length, out.dataStart);
  const length = load<u32>(out.dataStart);
  if (code != Code.OK) return new GetResult(code, null, length);
  return new GetResult(Code.OK, buf.subarray(0, <i32>length), length);
}

/**
 * Splits data of arbitrary length and stamps it with `batchId`, returning the
 * root reference. Uploads are deferred and are committed only if the execution
 * succeeds; one execution gets one batch.
 */
export function bytesPut(batchId: Uint8Array, data: Uint8Array): PutResult {
  if (batchId.length != ADDRESS_LENGTH) return new PutResult(Code.INVALID, null);

  const addrPtr = out.dataStart + 8;
  const code = <Code>swarm_bytes_put(batchId.dataStart, data.dataStart, <u32>data.length, addrPtr);
  if (code != Code.OK) return new PutResult(code, null);
  return new PutResult(Code.OK, copyAddress(addrPtr));
}

/**
 * Stores one content-addressed chunk verbatim: `data` is an 8-byte little-endian
 * span followed by at most 4096 bytes of payload.
 */
export function chunkPut(batchId: Uint8Array, data: Uint8Array): PutResult {
  if (batchId.length != ADDRESS_LENGTH) return new PutResult(Code.INVALID, null);
  if (data.length > MAX_CHUNK_LENGTH) return new PutResult(Code.INVALID, null);

  const addrPtr = out.dataStart + 8;
  const code = <Code>swarm_chunk_put(batchId.dataStart, data.dataStart, <u32>data.length, addrPtr);
  if (code != Code.OK) return new PutResult(code, null);
  return new PutResult(Code.OK, copyAddress(addrPtr));
}

/**
 * Fetches a module from Swarm and runs it, handing it `input` on stdin and
 * returning its stdout.
 *
 * The budgets are shared across the whole call tree, so nesting cannot multiply
 * an execution's allowance, and the depth limit bounds how deep it may go. A
 * nested module is always run as a WASI command.
 */
export function executeModule(
  address: Uint8Array,
  input: Uint8Array,
  hint: i32 = DEFAULT_READ_HINT
): ExecResult {
  if (address.length != ADDRESS_LENGTH) return new ExecResult(Code.INVALID, null, 0);

  let buf = new Uint8Array(hint > 0 ? hint : 0);
  store<u32>(out.dataStart, 0);
  let code = <Code>swarm_execute(
    address.dataStart,
    input.dataStart,
    <u32>input.length,
    buf.dataStart,
    <u32>buf.length,
    out.dataStart
  );
  if (code == Code.BUFFER_TOO_SMALL) {
    buf = new Uint8Array(<i32>load<u32>(out.dataStart));
    code = <Code>swarm_execute(
      address.dataStart,
      input.dataStart,
      <u32>input.length,
      buf.dataStart,
      <u32>buf.length,
      out.dataStart
    );
  }
  const length = load<u32>(out.dataStart);
  if (code != Code.OK) return new ExecResult(code, null, length);
  return new ExecResult(Code.OK, buf.subarray(0, <i32>length), length);
}

/** Copies the 32-byte address the host wrote into a fresh array. */
function copyAddress(ptr: usize): Uint8Array {
  const address = new Uint8Array(ADDRESS_LENGTH);
  memory.copy(address.dataStart, ptr, <usize>ADDRESS_LENGTH);
  return address;
}
