// upload — stores the request body on Swarm and returns the reference.
//
// stdin:  [32-byte postage batch id][payload]
// stdout: the 32-byte reference, or an error message
//
// The batch id can only have come from the caller: a module has no way to
// enumerate the node's batches. One execution gets one upload session and
// therefore one batch, and the session is committed only if the run succeeds.

import { bytesPut, codeName, readInput, writeOutput, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  const input = readInput();
  if (input.length < 32) {
    writeOutputString("error: expected [32-byte batch id][payload]");
    return;
  }

  const batchId = input.subarray(0, 32);
  const payload = input.subarray(32);

  const result = bytesPut(batchId, payload);
  if (!result.ok) {
    writeOutputString("error: " + codeName(result.code));
    return;
  }
  writeOutput(result.unwrap());
}
