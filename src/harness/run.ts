/**
 * Runs a module the way bee's execute endpoint does, in this process.
 *
 * The structure follows `pkg/compute/wazero.go` and `pkg/compute/host.go`: the
 * request body arrives on stdin, stdout becomes the output, the `swarm` module
 * is built per execution around a budget shared with every nested execution, and
 * a node-local failure is reported as `host-error` rather than as a verdict on
 * the program.
 *
 * Everything here is synchronous, because a host call is: the guest blocks
 * inside `swarm_bytes_get` until the node answers. A SwarmHost must therefore be
 * synchronous too.
 */

import {
  ADDRESS_LENGTH,
  Code,
  DEFAULT_DEPTH,
  DEFAULT_HOST_BYTES,
  DEFAULT_HOST_CALLS,
  type ExecutionResult,
  type Limits,
  MAX_CHUNK_LENGTH,
  type Status,
  WASI_ENTRYPOINT,
  WASI_MODULE,
} from "../types.ts";
import { checkModule, ModuleVerificationError, inspectModule } from "../verify.ts";
import { HostRefusal, MemoryHost, type SwarmHost } from "./host.ts";
import {
  ExitError,
  HARNESS_WASI_FUNCTIONS,
  UnsupportedSyscallError,
  createWasi,
} from "./wasi.ts";

export interface RunOptions {
  /** Request body handed to the module on stdin. */
  input?: Uint8Array | string;
  /** HTTP method the module sees as REQUEST_METHOD. Default "POST". */
  method?: string;
  /**
   * The node behind the `swarm` host calls. Defaults to a fresh MemoryHost;
   * pass null to run with node access switched off, where a module importing
   * `swarm` is invalid.
   */
  host?: SwarmHost | null;
  /** Budgets for the execution tree. */
  limits?: Limits;
  /** Extra environment variables. REQUEST_METHOD is set from `method`. */
  env?: Record<string, string>;
}

export interface RunResult extends ExecutionResult {
  /** What the module wrote to stderr. The node discards this. */
  stderr: string;
  /** Host calls the execution tree made. */
  hostCallsUsed: number;
  /** Bytes the host calls moved, in both directions. */
  hostBytesUsed: number;
}

/** The node work one execution tree may cause, shared across nested runs. */
class Budget {
  calls: number;
  bytes: number;
  readonly maxCalls: number;
  readonly maxBytes: number;

  constructor(limits: Limits) {
    this.maxCalls = limits.hostCalls || DEFAULT_HOST_CALLS;
    this.maxBytes = limits.hostBytes || DEFAULT_HOST_BYTES;
    this.calls = this.maxCalls;
    this.bytes = this.maxBytes;
  }

  useCall(): boolean {
    if (this.calls === 0) return false;
    this.calls--;
    return true;
  }

  /** Charges n bytes, all or nothing, so a refused call consumes nothing. */
  useBytes(n: number): boolean {
    if (n > this.bytes) return false;
    this.bytes -= n;
    return true;
  }
}

/** A node-local failure recorded by a host call; it outranks any trap. */
class HostAbort extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "HostAbort";
  }
}

/**
 * Runs a module against an in-memory node.
 *
 * Throws only when the harness itself cannot run the module (an unimplemented
 * syscall, for instance). Everything a node would call a verdict — a trap, an
 * invalid module — comes back in `status`.
 */
export function runLocal(wasm: Uint8Array, options: RunOptions = {}): RunResult {
  const limits = options.limits ?? {};
  const host = options.host === undefined ? new MemoryHost() : options.host;
  const budget = new Budget(limits);
  const input =
    typeof options.input === "string"
      ? new Uint8Array(Buffer.from(options.input, "utf8"))
      : (options.input ?? new Uint8Array(0));

  const result = execute(wasm, input, {
    method: options.method ?? "POST",
    env: options.env ?? {},
    host,
    limits,
    budget,
    depth: 0,
  });

  host?.commit?.(result.status === "ok");

  return {
    ...result,
    hostCallsUsed: budget.maxCalls - budget.calls,
    hostBytesUsed: budget.maxBytes - budget.bytes,
  };
}

interface ExecutionContext {
  method: string;
  env: Record<string, string>;
  host: SwarmHost | null;
  limits: Limits;
  budget: Budget;
  depth: number;
}

/** Runs one module at the given nesting depth. */
function execute(
  wasm: Uint8Array,
  input: Uint8Array,
  ctx: ExecutionContext
): ExecutionResult & { stderr: string } {
  // A nested module is always a WASI command: the caller's entrypoint describes
  // the outermost module only.
  const entrypoint = ctx.depth === 0 ? ctx.limits.entrypoint : undefined;

  const problems = checkModule(wasm, {
    entrypoint,
    hostAvailable: ctx.host !== null,
  });
  if (problems.length > 0) {
    return {
      status: "invalid-module",
      output: new Uint8Array(0),
      fuelConsumed: 0,
      trapMessage: new ModuleVerificationError(problems).message,
      stderr: "",
    };
  }
  assertHarnessSupports(wasm);

  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  let instance: WebAssembly.Instance | undefined;
  let hostError: Error | undefined;

  const memory = (): WebAssembly.Memory =>
    (instance as WebAssembly.Instance).exports["memory"] as WebAssembly.Memory;

  const imports: WebAssembly.Imports = {
    [WASI_MODULE]: createWasi({
      input,
      env: ctx.method ? { ...ctx.env, REQUEST_METHOD: ctx.method } : { ...ctx.env },
      memory,
      onStdout: (chunk) => stdout.push(chunk),
      onStderr: (chunk) => stderr.push(chunk),
    }),
  };
  if (ctx.host) {
    imports["swarm"] = createSwarmModule(ctx, memory, (err) => {
      if (!hostError) hostError = err;
    });
  }

  const finish = (status: Status, trapMessage?: string): ExecutionResult & { stderr: string } => ({
    status,
    output: Buffer.concat(status === "ok" || status === "trap" ? stdout : []),
    fuelConsumed: 0,
    trapMessage,
    stderr: Buffer.concat(stderr).toString("utf8"),
  });

  try {
    instance = new WebAssembly.Instance(new WebAssembly.Module(wasm as BufferSource), imports);
    const run = instance.exports[entrypoint ?? WASI_ENTRYPOINT];
    if (typeof run !== "function") {
      return finish("invalid-module", `entrypoint not exported: ${entrypoint ?? WASI_ENTRYPOINT}`);
    }
    run();
  } catch (err) {
    // A recorded node-local failure outranks however the guest unwound.
    if (hostError) return finish("host-error", hostError.message);
    if (err instanceof HostAbort) return finish("host-error", err.message);
    if (err instanceof UnsupportedSyscallError) throw err;
    if (err instanceof ExitError) {
      return err.code === 0 ? finish("ok") : finish("trap", err.message);
    }
    return finish("trap", (err as Error).message);
  }

  if (hostError) return finish("host-error", hostError.message);
  return finish("ok");
}

/** Reports a syscall gap in the harness, which is not a verdict on the module. */
function assertHarnessSupports(wasm: Uint8Array): void {
  for (const imported of inspectModule(wasm).imports) {
    if (
      imported.module === WASI_MODULE &&
      !HARNESS_WASI_FUNCTIONS.includes(imported.name as (typeof HARNESS_WASI_FUNCTIONS)[number])
    ) {
      throw new UnsupportedSyscallError(imported.name);
    }
  }
}

/** Builds the `swarm` host module for one execution. */
function createSwarmModule(
  ctx: ExecutionContext,
  memory: () => WebAssembly.Memory,
  recordHostError: (err: Error) => void
): WebAssembly.ModuleImports {
  const host = ctx.host as SwarmHost;
  const bytes = () => new Uint8Array(memory().buffer);
  const view = () => new DataView(memory().buffer);

  const read = (ptr: number, len: number): Uint8Array | null => {
    const memoryBytes = bytes();
    if (ptr + len > memoryBytes.length) return null;
    // Copy: the host keeps what it is given and the guest may reuse the buffer.
    return memoryBytes.slice(ptr, ptr + len);
  };
  const write = (ptr: number, data: Uint8Array): boolean => {
    const memoryBytes = bytes();
    if (ptr + data.length > memoryBytes.length) return false;
    memoryBytes.set(data, ptr);
    return true;
  };
  const writeU32 = (ptr: number, value: number): boolean => {
    const data = view();
    if (ptr + 4 > data.byteLength) return false;
    data.setUint32(ptr, value, true);
    return true;
  };

  /** Maps a host failure onto a result code, or aborts the run. */
  const classify = (err: unknown): number => {
    if (err instanceof HostRefusal) {
      switch (err.refusal) {
        case "not-found":
          return Code.NOT_FOUND;
        case "denied":
          return Code.DENIED;
        case "invalid":
          return Code.INVALID;
        case "too-large":
          return Code.BUDGET_EXHAUSTED;
      }
    }
    // Not a refusal: a node-local failure, which is never a program verdict.
    const abort = new HostAbort(err);
    recordHostError(abort);
    throw abort;
  };

  /**
   * Writes data into the guest buffer, always reporting the required length so
   * a too-small buffer can be retried. Bytes are charged on delivery only.
   */
  const deliver = (bufPtr: number, bufLen: number, outLenPtr: number, data: Uint8Array): number => {
    if (!writeU32(outLenPtr, data.length)) return Code.INVALID;
    if (data.length > bufLen) return Code.BUFFER_TOO_SMALL;
    if (!ctx.budget.useBytes(data.length)) return Code.BUDGET_EXHAUSTED;
    if (!write(bufPtr, data)) return Code.INVALID;
    return Code.OK;
  };

  const get = (
    fn: (address: Uint8Array) => Uint8Array,
    addrPtr: number,
    bufPtr: number,
    bufLen: number,
    outLenPtr: number
  ): number => {
    if (!ctx.budget.useCall()) return Code.BUDGET_EXHAUSTED;
    const address = read(addrPtr, ADDRESS_LENGTH);
    if (!address) return Code.INVALID;

    let data: Uint8Array;
    try {
      data = fn(address);
    } catch (err) {
      return classify(err);
    }
    // The node refuses an oversized payload before materialising it, which the
    // byte budget alone cannot express: it is charged only on delivery.
    if (data.length > ctx.budget.maxBytes) return Code.BUDGET_EXHAUSTED;
    return deliver(bufPtr, bufLen, outLenPtr, data);
  };

  const put = (
    fn: (batchId: Uint8Array, data: Uint8Array) => Uint8Array,
    batchPtr: number,
    dataPtr: number,
    dataLen: number,
    outAddrPtr: number,
    maxLen: number
  ): number => {
    if (!ctx.budget.useCall()) return Code.BUDGET_EXHAUSTED;
    if (maxLen > 0 && dataLen > maxLen) return Code.INVALID;
    // Charge the declared length before doing any work, so an oversized put is
    // refused without the node ever chunking it.
    if (!ctx.budget.useBytes(dataLen)) return Code.BUDGET_EXHAUSTED;

    const batchId = read(batchPtr, ADDRESS_LENGTH);
    if (!batchId) return Code.INVALID;
    const data = read(dataPtr, dataLen);
    if (!data) return Code.INVALID;

    let address: Uint8Array;
    try {
      address = fn(batchId, data);
    } catch (err) {
      return classify(err);
    }
    if (!write(outAddrPtr, address)) return Code.INVALID;
    return Code.OK;
  };

  return {
    swarm_bytes_get: (addrPtr: number, bufPtr: number, bufLen: number, outLenPtr: number) =>
      get((address) => host.bytesGet(address), addrPtr, bufPtr, bufLen, outLenPtr),

    swarm_chunk_get: (addrPtr: number, bufPtr: number, bufLen: number, outLenPtr: number) =>
      get((address) => host.chunkGet(address), addrPtr, bufPtr, bufLen, outLenPtr),

    swarm_bytes_put: (batchPtr: number, dataPtr: number, dataLen: number, outAddrPtr: number) =>
      put((batch, data) => host.bytesPut(batch, data), batchPtr, dataPtr, dataLen, outAddrPtr, 0),

    swarm_chunk_put: (batchPtr: number, dataPtr: number, dataLen: number, outAddrPtr: number) =>
      put(
        (batch, data) => host.chunkPut(batch, data),
        batchPtr,
        dataPtr,
        dataLen,
        outAddrPtr,
        MAX_CHUNK_LENGTH
      ),

    swarm_execute: (
      addrPtr: number,
      inputPtr: number,
      inputLen: number,
      bufPtr: number,
      bufLen: number,
      outLenPtr: number
    ): number => {
      if (!ctx.budget.useCall()) return Code.BUDGET_EXHAUSTED;
      // The depth limit counts execution levels including the outermost, so a
      // limit of 1 permits no nesting at all.
      const maxDepth = ctx.limits.depth || DEFAULT_DEPTH;
      if (ctx.depth + 1 >= maxDepth) return Code.BUDGET_EXHAUSTED;
      if (!ctx.budget.useBytes(inputLen)) return Code.BUDGET_EXHAUSTED;

      const address = read(addrPtr, ADDRESS_LENGTH);
      if (!address) return Code.INVALID;
      const nestedInput = read(inputPtr, inputLen);
      if (!nestedInput) return Code.INVALID;

      let module: Uint8Array;
      try {
        module = host.bytesGet(address);
      } catch (err) {
        return classify(err);
      }
      if (!ctx.budget.useBytes(module.length)) return Code.BUDGET_EXHAUSTED;

      const nested = execute(module, nestedInput, { ...ctx, depth: ctx.depth + 1 });
      switch (nested.status) {
        case "ok":
          return deliver(bufPtr, bufLen, outLenPtr, nested.output);
        case "host-error": {
          // A node-local failure inside the child is one here too.
          const abort = new HostAbort(new Error(`nested execution failed: ${nested.trapMessage}`));
          recordHostError(abort);
          throw abort;
        }
        default:
          // A verdict on the child, which the caller may handle.
          return Code.EXEC_FAILED;
      }
    },
  };
}
