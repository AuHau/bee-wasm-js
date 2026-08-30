// Every way a response call is refused, in one module. Nothing traps.
// stdout: [6 x 4-byte code] in the order attempted.
import { Code, setHeader, setStatus, writeOutput } from "bee-wasm-js/assembly";

export function _start(): void {
  const codes = new Uint8Array(24);
  const at = codes.dataStart;

  store<u32>(at, <u32>setHeader("X\r\nInjected", "v"));
  store<u32>(at + 4, <u32>setHeader("Swarm-Wasm-Status", "trap"));
  store<u32>(at + 8, <u32>setHeader("Access-Control-Allow-Origin", "*"));
  store<u32>(at + 12, <u32>setHeader("Set-Cookie", "a=b"));
  store<u32>(at + 16, <u32>setStatus(99));
  store<u32>(at + 20, <u32>setHeader("X-Value", "has\ttab and \x01control"));

  writeOutput(codes);
}
