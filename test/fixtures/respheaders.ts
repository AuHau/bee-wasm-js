// Sets a status and three headers, one of them a repeat, then writes a body.
// Imports nothing from the data half, so it must also run with node access off.
import { setContentType, setHeader, setStatus, writeOutputString } from "bee-wasm-js/assembly";

export function _start(): void {
  setStatus(201);
  setContentType("text/css");
  setHeader("Cache-Control", "max-age=60");
  setHeader("Link", "</a>; rel=next");
  writeOutputString("body{}");
}
