// Uploads and then dies. The session must not be committed.
import { bytesPut, readInput } from "bee-wasm-js/assembly";

export function _start(): void {
  const input = readInput();
  bytesPut(input.subarray(0, 32), input.subarray(32));
  unreachable();
}
