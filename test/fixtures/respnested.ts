// Sets one valid header and reports the code. OK outermost, DENIED when the
// module is reached through executeModule.
// stdout: [4-byte code]
import { setHeader, writeOutput } from "bee-wasm-js/assembly";

export function _start(): void {
  const out = new Uint8Array(4);
  store<u32>(out.dataStart, <u32>setHeader("X-Depth", "here"));
  writeOutput(out);
}
