// echo — the smallest useful module: it reads the request body and writes it
// back, prefixed with the HTTP method the endpoint was called with.
//
// No host calls, so it runs on a node with node access switched off.

import { readInput, requestMethod, writeOutput, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  writeOutputString(requestMethod() + " ");
  writeOutput(readInput());
}
