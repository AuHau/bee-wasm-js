// nested — runs another module stored on Swarm and returns what it wrote.
//
// stdin:  [32-byte module address][input for that module]
// stdout: the nested module's output
//
// The budgets are shared across the whole call tree, so nesting cannot multiply
// an execution's allowance, and the depth limit counts levels including this
// one: a limit of 1 permits no nesting at all.

import { codeName, executeModule, readInput, writeError, writeOutput, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  const input = readInput();
  if (input.length < 32) {
    writeOutputString("error: expected [32-byte module address][input]");
    return;
  }

  const result = executeModule(input.subarray(0, 32), input.subarray(32));
  if (!result.ok) {
    writeError("swarm_execute: " + codeName(result.code));
    writeOutputString("error: " + codeName(result.code));
    return;
  }
  writeOutput(result.unwrap());
}
