// Sets a status and a header, writes output, then aborts. The output survives
// as evidence; the response metadata does not.
import { abort, setContentType, setStatus, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  setStatus(418);
  setContentType("text/plain");
  writeOutputString("part");
  abort("deliberate", null, 0, 0);
}
