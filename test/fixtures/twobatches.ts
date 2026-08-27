// Uploads with two different batch ids and reports both result codes.
// stdin:  [32-byte batch a][32-byte batch b][payload]
// stdout: [4-byte code a][4-byte code b]
import { bytesPut, readInput, writeOutput } from "bee-wasm-js/assembly";

export function _start(): void {
  const input = readInput();
  const first = bytesPut(input.subarray(0, 32), input.subarray(64));
  const second = bytesPut(input.subarray(32, 64), input.subarray(64));

  const out = new Uint8Array(8);
  store<u32>(out.dataStart, <u32>first.code);
  store<u32>(out.dataStart + 4, <u32>second.code);
  writeOutput(out);
}
