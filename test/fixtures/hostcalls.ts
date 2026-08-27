// Fetches the same reference until the node refuses.
// stdin:  [32-byte reference]
// stdout: [4-byte successful calls][4-byte result code that stopped the loop]
import { readInput, bytesGet, writeOutput } from "bee-wasm-js/assembly";

export function _start(): void {
  const address = readInput();
  let calls: u32 = 0;
  let code: u32 = 0;
  while (calls < 1000) {
    const result = bytesGet(address);
    if (!result.ok) {
      code = <u32>result.code;
      break;
    }
    calls++;
  }
  const out = new Uint8Array(8);
  store<u32>(out.dataStart, calls);
  store<u32>(out.dataStart + 4, code);
  writeOutput(out);
}
