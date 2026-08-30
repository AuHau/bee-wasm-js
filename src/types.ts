/**
 * Shared vocabulary between the guest ABI, the local harness and the node.
 *
 * The values here mirror bee: `pkg/compute/compute.go` (Status),
 * `pkg/compute/host.go` (result codes, the swarm export set) and
 * `pkg/compute/limits.go` (the default budgets). They are the contract, so keep
 * them in step with those files.
 */

/** Length of a Swarm address, reference or postage batch id, in bytes. */
export const ADDRESS_LENGTH = 32;

/** Largest payload `swarm_chunk_put` accepts: 8-byte span + up to 4096 bytes. */
export const MAX_CHUNK_LENGTH = 4104;

/** The host module a guest reaches the node through. */
export const SWARM_MODULE = "swarm";

/** The only other module a guest may import from. */
export const WASI_MODULE = "wasi_snapshot_preview1";

/** Entrypoint of a WASI command module. */
export const WASI_ENTRYPOINT = "_start";

/**
 * The functions the swarm host module defines that reach the node's data. They
 * exist only when the node has node access.
 */
export const SWARM_HOST_EXPORTS = [
  "swarm_bytes_get",
  "swarm_bytes_put",
  "swarm_chunk_get",
  "swarm_chunk_put",
  "swarm_execute",
] as const;

/**
 * The functions that shape the HTTP response. They cause no node work, so bee
 * defines them whether or not node access is available: setting a Content-Type
 * is not a reason to need a host.
 */
export const SWARM_RESPONSE_EXPORTS = ["swarm_response_status", "swarm_response_header"] as const;

/** Everything the swarm host module defines when node access is available. */
export const SWARM_EXPORTS = [...SWARM_RESPONSE_EXPORTS, ...SWARM_HOST_EXPORTS] as const;

/** Result code every swarm host function returns. */
export const Code = {
  OK: 0,
  NOT_FOUND: 1,
  DENIED: 2,
  BUDGET_EXHAUSTED: 3,
  BUFFER_TOO_SMALL: 4,
  INVALID: 5,
  EXEC_FAILED: 6,
} as const;

export type Code = (typeof Code)[keyof typeof Code];

/** Name of a result code, for messages. */
export function codeName(code: number): string {
  const found = Object.entries(Code).find(([, value]) => value === code);
  return found ? found[0] : `UNKNOWN(${code})`;
}

/**
 * Verdict on an execution.
 *
 * `ok`, `trap` and `invalid-module` are verdicts on the program. `host-error`
 * is a failure local to the node and is never a statement about the module.
 */
export type Status = "ok" | "trap" | "invalid-module" | "host-error";

/** Budgets bounding one execution tree. Zero or absent means the default. */
export interface Limits {
  /** Response headers a module may set. Default 32. */
  responseHeaders?: number;
  /** Total size of those headers, name plus value. Default 8 KiB. */
  responseHeaderBytes?: number;
  /** Maximum linear memory, in bytes. */
  memory?: number;
  /** Exported function to invoke instead of `_start`. */
  entrypoint?: string;
  /** Host calls one execution tree may make. Default 64. */
  hostCalls?: number;
  /** Bytes the host calls of one tree may move, both directions. Default 32 MiB. */
  hostBytes?: number;
  /** Execution levels a swarm_execute tree may reach, outermost included. Default 4. */
  depth?: number;
}

/** Defaults bee applies when a limit is left unset (pkg/compute/limits.go). */
export const DEFAULT_HOST_CALLS = 64;
export const DEFAULT_HOST_BYTES = 32 * 1024 * 1024;
export const DEFAULT_DEPTH = 4;
export const DEFAULT_RESPONSE_HEADERS = 32;
export const DEFAULT_RESPONSE_HEADER_BYTES = 8 * 1024;

/**
 * Hard caps on a single response header, not configurable on a node either. Both
 * are checked before any guest memory is read, so an absurd length costs nothing.
 */
export const MAX_RESPONSE_HEADER_NAME_LENGTH = 128;
export const MAX_RESPONSE_HEADER_VALUE_LENGTH = 4 * 1024;

/**
 * Response headers a guest may not set (`pkg/compute/host.go`). This is a
 * denylist, unlike the request direction: a response header carries only what
 * the guest already knows, while a request header carries the operator's
 * secrets.
 */
export const RESPONSE_HEADER_DENY_PREFIXES = ["swarm-wasm-", "access-control-"] as const;

export const RESPONSE_HEADER_DENYLIST = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "host",
  "set-cookie",
  "strict-transport-security",
  "public-key-pins",
  "clear-site-data",
] as const;

/** Whether a guest is forbidden from setting this response header. */
export function isDeniedResponseHeader(name: string): boolean {
  const lower = name.toLowerCase();
  if (RESPONSE_HEADER_DENY_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  return (RESPONSE_HEADER_DENYLIST as readonly string[]).includes(lower);
}

/**
 * Request headers bee forwards to a module as CGI `HTTP_*` variables when the
 * operator has not configured a list (`defaultRequestHeaders` in pkg/api).
 * Authorization, Proxy-Authorization and Cookie can never be forwarded.
 */
export const REQUEST_HEADER_ALLOWLIST = [
  "Accept",
  "Accept-Language",
  "Host",
  "If-None-Match",
  "If-Modified-Since",
  "Range",
  "Referer",
  "User-Agent",
  "X-Requested-With",
  "Swarm-Postage-Batch-Id",
] as const;

/**
 * The HTTP status and headers a module asked for through `swarm_response_*`.
 *
 * Absent when the module set nothing, which is the pre-existing behaviour: a
 * module that never calls those functions is rendered exactly as it always was.
 */
export interface ResponseMeta {
  /** The status the module set, or undefined when it set none. */
  status?: number;
  /** The headers it set, in order. Repeats are kept: Link and Vary repeat. */
  headers: Array<[name: string, value: string]>;
}

/** Result of an execution, local or remote. */
export interface ExecutionResult {
  status: Status;
  output: Uint8Array;
  trapMessage?: string;
  /**
   * What the module asked for through `swarm_response_*`. Populated only on a
   * clean run: a module that traps sets no headers, as it stores nothing.
   */
  response?: ResponseMeta;
}

/** Hex encoding of an address, without a 0x prefix. */
export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Decodes a hex address, with or without a 0x prefix. */
export function fromHex(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error(`not a hex string: ${hex}`);
  }
  return new Uint8Array(Buffer.from(clean, "hex"));
}
