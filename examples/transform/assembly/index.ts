// transform — reads a 32-byte Swarm reference from the request body, fetches
// what it points at and writes it back upper-cased.
//
// It shows the shape of a read: one call with the default hint, a second only if
// the payload did not fit, and a branch on the result code instead of a trap.

import { Code, bytesGet, codeName, readInput, writeError, writeOutput, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  const reference = readInput();
  if (reference.length != 32) {
    writeOutputString("error: expected a 32-byte reference on stdin");
    return;
  }

  const result = bytesGet(reference);
  if (!result.ok) {
    // Reporting the refusal beats trapping: the caller gets a 200 with an
    // explanation, and anything the execution had staged is still committed.
    writeError("bytes_get: " + codeName(result.code));
    writeOutputString(result.code == Code.NOT_FOUND ? "error: not found" : "error: " + codeName(result.code));
    return;
  }

  writeOutput(upperCase(result.unwrap()));
}

/** Upper-cases ASCII letters in place. */
function upperCase(data: Uint8Array): Uint8Array {
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (byte >= 0x61 && byte <= 0x7a) data[i] = byte - 32;
  }
  return data;
}
