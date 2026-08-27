// Replacements for the AssemblyScript runtime imports.
//
// By default `asc` imports abort, seed and trace from a module named `env`, and
// the sandbox rejects every namespace except `swarm` and
// `wasi_snapshot_preview1` before the module runs. The build wires these in with
// `--use abort=bee-wasm-js/runtime/abort` and friends, so the emitted module has
// no `env` import at all.
//
// Nothing here touches module-level state: abort may run before global
// initialisation has finished.

import { FD_STDERR, fd_write, proc_exit, random_get } from "./wasi";

/** Exit code an aborting module leaves behind. Bee reports it as a trap. */
export const ABORT_EXIT_CODE: u32 = 134;

/**
 * Called for a failed assertion, an out-of-range access or an explicit `throw`.
 * AssemblyScript has no exceptions, so this never returns: it reports on stderr
 * and exits, which bee classifies as a `trap` verdict and which rolls back any
 * upload the execution had staged.
 */
export function abort(
  message: string | null,
  fileName: string | null,
  lineNumber: u32,
  columnNumber: u32
): void {
  let text = "abort: " + (message ? message : "(no message)");
  if (fileName) {
    text += " at " + fileName + ":" + lineNumber.toString() + ":" + columnNumber.toString();
  }
  writeStderr(text + "\n");
  proc_exit(ABORT_EXIT_CODE);
}

/** Called by `trace()`. Debug output goes to stderr, never to the response. */
export function trace(
  message: string,
  n: i32 = 0,
  a0: f64 = 0,
  a1: f64 = 0,
  a2: f64 = 0,
  a3: f64 = 0,
  a4: f64 = 0
): void {
  let text = "trace: " + message;
  if (n >= 1) text += " " + a0.toString();
  if (n >= 2) text += " " + a1.toString();
  if (n >= 3) text += " " + a2.toString();
  if (n >= 4) text += " " + a3.toString();
  if (n >= 5) text += " " + a4.toString();
  writeStderr(text + "\n");
}

/** Seeds Math.random from the WASI CSPRNG. */
export function seed(): f64 {
  const buf = new Uint8Array(8);
  if (random_get(buf.dataStart, 8) != 0) return 0;
  return load<f64>(buf.dataStart);
}

/**
 * Writes to stderr using a single allocation that holds both the iovec and the
 * encoded text, so this works without any pre-initialised scratch space.
 */
function writeStderr(text: string): void {
  const encoded = Uint8Array.wrap(String.UTF8.encode(text));
  const frame = new Uint8Array(8 + encoded.length);
  const dataPtr = frame.dataStart + 8;
  memory.copy(dataPtr, encoded.dataStart, <usize>encoded.length);
  store<u32>(frame.dataStart, <u32>dataPtr);
  store<u32>(frame.dataStart + 4, <u32>encoded.length);
  const written = new Uint8Array(4);
  fd_write(FD_STDERR, frame.dataStart, 1, written.dataStart);
}
