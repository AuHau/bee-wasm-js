// Standard input and output as bee wires them: the request body arrives on
// stdin, whatever the module writes to stdout becomes the response. Stderr is
// discarded by the node but captured by the local test harness, which makes it
// the place for debug output.

import {
  FD_STDERR,
  FD_STDIN,
  FD_STDOUT,
  environ_get,
  environ_sizes_get,
  fd_read,
  fd_write,
} from "./wasi";

/** Scratch space for one iovec (ptr, len) plus a returned length. */
const iov = new Uint8Array(8);
const nres = new Uint8Array(4);

/** Initial read buffer; doubled as needed. */
const INITIAL_INPUT_CAPACITY: i32 = 4096;

/**
 * Reads the whole request body from stdin.
 *
 * Returns an empty array when the request had no body.
 */
export function readInput(): Uint8Array {
  let buf = new Uint8Array(INITIAL_INPUT_CAPACITY);
  let len = 0;
  while (true) {
    if (len == buf.length) {
      const grown = new Uint8Array(buf.length * 2);
      grown.set(buf);
      buf = grown;
    }
    store<u32>(iov.dataStart, <u32>(buf.dataStart + <usize>len));
    store<u32>(iov.dataStart + 4, <u32>(buf.length - len));
    if (fd_read(FD_STDIN, iov.dataStart, 1, nres.dataStart) != 0) break;
    const n = load<u32>(nres.dataStart);
    if (n == 0) break; // end of input
    len += <i32>n;
  }
  return buf.subarray(0, len);
}

/** Writes bytes to stdout, which is the response body. */
export function writeOutput(data: Uint8Array): void {
  writeAll(FD_STDOUT, data.dataStart, data.length);
}

/** Writes a string to stdout as UTF-8. */
export function writeOutputString(text: string): void {
  const encoded = Uint8Array.wrap(String.UTF8.encode(text));
  writeAll(FD_STDOUT, encoded.dataStart, encoded.length);
}

/** Writes a line to stderr. The node discards it; the harness captures it. */
export function writeError(text: string): void {
  const encoded = Uint8Array.wrap(String.UTF8.encode(text + "\n"));
  writeAll(FD_STDERR, encoded.dataStart, encoded.length);
}

/** Writes len bytes at ptr to fd, looping over partial writes. */
function writeAll(fd: u32, ptr: usize, len: i32): void {
  let off = 0;
  while (off < len) {
    store<u32>(iov.dataStart, <u32>(ptr + <usize>off));
    store<u32>(iov.dataStart + 4, <u32>(len - off));
    if (fd_write(fd, iov.dataStart, 1, nres.dataStart) != 0) return;
    const n = load<u32>(nres.dataStart);
    if (n == 0) return;
    off += <i32>n;
  }
}

/**
 * Reads an environment variable, returning "" when it is not set.
 *
 * Bee never inherits the host environment: the only variables a module sees are
 * the ones the endpoint derives from the request.
 */
export function getEnv(name: string): string {
  const counts = new Uint8Array(8);
  if (environ_sizes_get(counts.dataStart, counts.dataStart + 4) != 0) return "";
  const count = load<u32>(counts.dataStart);
  const bufSize = load<u32>(counts.dataStart + 4);
  if (count == 0) return "";

  const pointers = new Uint8Array(<i32>count * 4);
  const buf = new Uint8Array(<i32>bufSize);
  if (environ_get(pointers.dataStart, buf.dataStart) != 0) return "";

  const prefix = name + "=";
  for (let i: u32 = 0; i < count; i++) {
    const entry = <usize>load<u32>(pointers.dataStart + <usize>(i * 4));
    const text = String.UTF8.decodeUnsafe(entry, cstringLength(entry));
    if (text.startsWith(prefix)) return text.substring(prefix.length);
  }
  return "";
}

/**
 * The HTTP method the endpoint was called with, exposed CGI-style as
 * REQUEST_METHOD. Empty when the caller did not supply one.
 */
export function requestMethod(): string {
  return getEnv("REQUEST_METHOD");
}

/** Length of a NUL-terminated C string. */
function cstringLength(ptr: usize): usize {
  let len: usize = 0;
  while (load<u8>(ptr + len) != 0) len++;
  return len;
}
