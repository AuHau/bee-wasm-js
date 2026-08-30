// bee-wasm-js — guest library for Swarm WASM modules.
//
// A module built against this library reads its input from stdin, may reach the
// node through the `swarm` host calls, and writes its result to stdout:
//
//   import { pathInfo, setContentType, writeOutputString } from "bee-wasm-js/assembly";
//
//   export function _start(): void {
//     if (pathInfo() == "/style.css") {
//       setContentType("text/css");
//       writeOutputString("body { color: red }");
//     }
//   }

export {
  ADDRESS_LENGTH,
  Code,
  MAX_CHUNK_LENGTH,
  MAX_HEADER_NAME_LENGTH,
  MAX_HEADER_VALUE_LENGTH,
  codeName,
} from "./abi";
export {
  swarm_bytes_get,
  swarm_bytes_put,
  swarm_chunk_get,
  swarm_chunk_put,
  swarm_execute,
  swarm_response_header,
  swarm_response_status,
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
export {
  getEnv,
  pathInfo,
  queryString,
  readInput,
  requestContentLength,
  requestContentType,
  requestHeader,
  requestMethod,
  requestURI,
  scriptName,
  writeError,
  writeOutput,
  writeOutputString,
} from "./io";
export { redirect, setContentType, setHeader, setStatus } from "./response";
export { ABORT_EXIT_CODE, abort, seed, trace } from "./runtime";
