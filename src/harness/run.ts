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

import { buildCgiEnv } from "../cgi.ts";
import {
  ADDRESS_LENGTH,
  Code,
  DEFAULT_DEPTH,
  DEFAULT_HOST_BYTES,
  DEFAULT_HOST_CALLS,
  DEFAULT_RESPONSE_HEADER_BYTES,
  DEFAULT_RESPONSE_HEADERS,
  type ExecutionResult,
  isDeniedResponseHeader,
  type Limits,
  MAX_CHUNK_LENGTH,
  MAX_RESPONSE_HEADER_NAME_LENGTH,
  MAX_RESPONSE_HEADER_VALUE_LENGTH,
  type ResponseMeta,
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
  /**
   * Extra environment variables, appended after the derived ones.
   *
   * Bee derives everything a module sees from the request, so prefer `path`,
   * `query` and `headers`: this is for a variable the node would not set, which
   * is a thing to reach for rarely.
   */
  env?: Record<string, string>;
  /** PATH_INFO: "" for `/@/{addr}`, "/" for `/@/{addr}/`, "/x/y" beyond. */
  path?: string;
  /** QUERY_STRING, raw and undecoded, with no leading "?". */
  query?: string;
  /** SCRIPT_NAME: where the module is mounted. */
  scriptName?: string;
  /** Request headers. Only the ones bee forwards reach the guest. */
  headers?: Record<string, string | string[]>;
  /**
   * A path and query in one, e.g. "/blob/abc?raw=1". A convenience over setting
   * `path` and `query` separately; those win if both are given.
   */
  url?: string;
}

export interface RunResult extends ExecutionResult {
  /** What the module wrote to stderr. The node discards this. */
  stderr: string;
  /**
   * The status and headers the module set, absent when it set none or when the
   * run did not finish cleanly.
   */
  response?: ResponseMeta;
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

  const [urlPath, urlQuery] = splitUrl(options.url);
  const method = options.method ?? "POST";
  const response = new ResponseState(limits);

  // The same derivation bee performs, so a module sees the same environment
  // here as it does on a node.
  const env: Array<readonly [string, string]> = [
    ...buildCgiEnv({
      method,
      scriptName: options.scriptName ?? "",
      path: options.path ?? urlPath,
      query: options.query ?? urlQuery,
      headers: options.headers,
      contentLength: input.length,
    }),
    ...Object.entries(options.env ?? {}),
  ];

  const result = execute(wasm, input, {
    method,
    env,
    host,
    limits,
    budget,
    response,
    depth: 0,
  });

  host?.commit?.(result.status === "ok");

  return {
    ...result,
    // Only a clean run commits its response metadata, exactly as only a clean
    // run commits its uploads.
    response: result.status === "ok" && !response.empty ? response.snapshot() : undefined,
    hostCallsUsed: budget.maxCalls - budget.calls,
    hostBytesUsed: budget.maxBytes - budget.bytes,
  };
}

/** Splits "/path?query" into its parts. */
function splitUrl(url: string | undefined): [path: string, query: string] {
  if (!url) return ["", ""];
  const at = url.indexOf("?");
  return at < 0 ? [url, ""] : [url.slice(0, at), url.slice(at + 1)];
}

interface ExecutionContext {
  method: string;
  env: ReadonlyArray<readonly [string, string]>;
  host: SwarmHost | null;
  limits: Limits;
  budget: Budget;
  /**
   * The response the outermost execution is building. Nested executions get
   * null, which is what makes the response calls answer DENIED there — a module
   * fetched through swarm_execute must not rewrite its caller's response.
   */
  response: ResponseState | null;
  depth: number;
}

/**
 * Accumulates what the guest asked for through `swarm_response_*`, applying the
 * same caps and the same order of checks bee's `responseState` does. The order
 * is the contract: a module must get the same result code here and on a node.
 */
class ResponseState {
  status: number | undefined;
  readonly headers: Array<[string, string]> = [];
  private bytes = 0;
  private readonly maxHeaders: number;
  private readonly maxBytes: number;

  constructor(limits: Limits) {
    this.maxHeaders = limits.responseHeaders || DEFAULT_RESPONSE_HEADERS;
    this.maxBytes = limits.responseHeaderBytes || DEFAULT_RESPONSE_HEADER_BYTES;
  }

  setStatus(code: number): Code {
    // 1xx is refused: an informational status desynchronises the connection.
    if (code < 200 || code > 599) return Code.INVALID;
    this.status = code;
    return Code.OK;
  }

  addHeader(name: string, value: string): Code {
    if (!isValidHeaderName(name) || !isValidHeaderValue(value)) return Code.INVALID;
    if (isDeniedResponseHeader(name)) return Code.DENIED;
    if (this.headers.length >= this.maxHeaders) return Code.BUDGET_EXHAUSTED;
    const size = name.length + value.length;
    if (size > this.maxBytes - this.bytes) return Code.BUDGET_EXHAUSTED;
    this.bytes += size;
    this.headers.push([name, value]);
    return Code.OK;
  }

  snapshot(): ResponseMeta {
    return { status: this.status, headers: [...this.headers] };
  }

  get empty(): boolean {
    return this.status === undefined && this.headers.length === 0;
  }
}

/** An RFC 9110 token, which is what a header name must be. */
function isValidHeaderName(name: string): boolean {
  return name.length > 0 && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
}

/**
 * HTAB and printable ASCII only.
 *
 * Stricter than RFC 9110, which also permits obs-text: those bytes have no
 * agreed encoding and are a smuggling surface. Rejecting control characters
 * subsumes CR/LF injection.
 */
function isValidHeaderValue(value: string): boolean {
  return !/[^\t\x20-\x7e]/.test(value);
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
      env: ctx.env,
      memory,
      onStdout: (chunk) => stdout.push(chunk),
      onStderr: (chunk) => stderr.push(chunk),
    }),
  };
  // Always instantiated: the response half causes no node work, so bee defines
  // it whether or not node access is available.
  imports["swarm"] = createSwarmModule(ctx, memory, (err) => {
    if (!hostError) hostError = err;
  });

  const finish = (status: Status, trapMessage?: string): ExecutionResult & { stderr: string } => ({
    status,
    output: Buffer.concat(status === "ok" || status === "trap" ? stdout : []),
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
  // null when the node runs without node access: the data half is then simply
  // not defined, and a module importing it never links.
  const host = ctx.host;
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

  // The response pair is always defined: it causes no node work, so bee offers
  // it even with node access switched off. The check order below mirrors
  // hostState.responseHeader in pkg/compute/host.go exactly — lengths before any
  // memory is read, so an absurd length costs nothing.
  const responseModule: WebAssembly.ModuleImports = {
    swarm_response_status: (code: number): number => {
      if (!ctx.response) return Code.DENIED;
      return ctx.response.setStatus(code);
    },

    swarm_response_header: (
      namePtr: number,
      nameLen: number,
      valuePtr: number,
      valueLen: number
    ): number => {
      if (!ctx.response) return Code.DENIED;
      if (
        nameLen === 0 ||
        nameLen > MAX_RESPONSE_HEADER_NAME_LENGTH ||
        valueLen > MAX_RESPONSE_HEADER_VALUE_LENGTH
      ) {
        return Code.INVALID;
      }
      const name = read(namePtr, nameLen);
      if (!name) return Code.INVALID;
      const value = read(valuePtr, valueLen);
      if (!value) return Code.INVALID;
      return ctx.response.addHeader(
        Buffer.from(name).toString("utf8"),
        Buffer.from(value).toString("utf8")
      );
    },
  };

  if (!host) return responseModule;

  return {
    ...responseModule,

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

      // The child shares the budget and the environment but never the response.
      const nested = execute(module, nestedInput, {
        ...ctx,
        response: null,
        depth: ctx.depth + 1,
      });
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
