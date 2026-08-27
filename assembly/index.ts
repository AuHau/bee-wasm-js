// bee-wasm-js — guest library for Swarm WASM modules.
//
// A module built against this library reads its input from stdin, may reach the
// node through the `swarm` host calls, and writes its result to stdout:
//
//   import { readInput, writeOutput, bytesGet } from "bee-wasm-js";
//
//   export function _start(): void {
//     const result = bytesGet(readInput());
//     writeOutput(result.unwrap());
//   }

export { ADDRESS_LENGTH, Code, MAX_CHUNK_LENGTH, codeName } from "./abi";
export {
  swarm_bytes_get,
  swarm_bytes_put,
  swarm_chunk_get,
  swarm_chunk_put,
  swarm_execute,
} from "./abi";
export {
  DEFAULT_READ_HINT,
  ExecResult,
  GetResult,
  PutResult,
  bytesGet,
  bytesPut,
  chunkGet,
  chunkPut,
  executeModule,
} from "./swarm";
export { getEnv, readInput, requestMethod, writeError, writeOutput, writeOutputString } from "./io";
export { ABORT_EXIT_CODE, abort, seed, trace } from "./runtime";
