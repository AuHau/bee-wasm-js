/**
 * bee-wasm-js — build, test and run Swarm WASM modules.
 *
 * The guest library lives in `assembly/` and is imported from AssemblyScript as
 * `bee-wasm-js/assembly`. This entry point is the Node side: compiling a module,
 * checking it against the sandbox's rules, running it locally, and talking to a
 * node.
 */

export { BuildError, DEFAULT_RUNTIME_MODULE, build } from "./build.ts";
export type { BuildOptions, BuildResult } from "./build.ts";

export { BeeClient } from "./client.ts";
export type {
  BeeClientOptions,
  ExecuteOptions,
  RemoteExecutionResult,
  UploadOptions,
} from "./client.ts";

/** Re-exported from bee-js, which the client is built on. */
export { Bee, BeeError, BeeResponseError, Reference } from "@ethersphere/bee-js";

export { ModuleVerificationError, checkModule, inspectModule, verifyModule } from "./verify.ts";
export type { ModuleInterface, VerifyOptions } from "./verify.ts";

export {
  BRANCHES,
  CHUNK_PAYLOAD_SIZE,
  HostRefusal,
  MemoryHost,
  SPAN_SIZE,
} from "./harness/host.ts";
export type { MemoryHostOptions, RefusalCode, SwarmHost } from "./harness/host.ts";

export { runLocal } from "./harness/run.ts";
export type { RunOptions, RunResult } from "./harness/run.ts";

export {
  ExitError,
  HARNESS_WASI_FUNCTIONS,
  UnsupportedSyscallError,
} from "./harness/wasi.ts";

export {
  ADDRESS_LENGTH,
  Code,
  DEFAULT_DEPTH,
  DEFAULT_HOST_BYTES,
  DEFAULT_HOST_CALLS,
  DEFAULT_RESPONSE_HEADER_BYTES,
  DEFAULT_RESPONSE_HEADERS,
  MAX_CHUNK_LENGTH,
  MAX_RESPONSE_HEADER_NAME_LENGTH,
  MAX_RESPONSE_HEADER_VALUE_LENGTH,
  REQUEST_HEADER_ALLOWLIST,
  RESPONSE_HEADER_DENY_PREFIXES,
  RESPONSE_HEADER_DENYLIST,
  SWARM_EXPORTS,
  SWARM_HOST_EXPORTS,
  SWARM_MODULE,
  SWARM_RESPONSE_EXPORTS,
  WASI_ENTRYPOINT,
  WASI_MODULE,
  codeName,
  fromHex,
  isDeniedResponseHeader,
  toHex,
} from "./types.ts";
export type { ExecutionResult, Limits, ResponseMeta, Status } from "./types.ts";

export {
  DEFAULT_MAX_ENV_BYTES,
  FORBIDDEN_REQUEST_HEADERS,
  MAX_REQUEST_HEADER_VALUE_LENGTH,
  buildCgiEnv,
  cgiName,
  envSize,
} from "./cgi.ts";
export type { CgiOptions, EnvVar } from "./cgi.ts";
