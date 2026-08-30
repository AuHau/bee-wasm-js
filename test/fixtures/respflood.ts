// Sets headers until the node refuses, which is how the caps are observed.
// stdout: [4-byte accepted count][4-byte code that stopped the loop]
import { Code, setHeader, writeOutput } from "bee-wasm-js/assembly";

export function _start(): void {
  let accepted: u32 = 0;
  let code: u32 = 0;
  while (accepted < 10000) {
    const result = setHeader("X-Pad", "0123456789");
    if (result != Code.OK) {
      code = <u32>result;
      break;
    }
    accepted++;
  }
  const out = new Uint8Array(8);
  store<u32>(out.dataStart, accepted);
  store<u32>(out.dataStart + 4, code);
  writeOutput(out);
}
