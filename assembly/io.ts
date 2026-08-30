// Standard input and output as bee wires them: the request body arrives on
// stdin, whatever the module writes to stdout becomes the response. Stderr is
// discarded by the node but captured by the local test harness, which makes it
// the place for debug output.
//
// The rest of the request arrives through the environment, CGI-style: the
// method, the path, the query and the allowlisted headers. The host environment
// is never inherited, so these are the only variables a module ever sees.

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

/**
 * The path after the module's address, which is what a module routes on.
 *
 * Empty for `/@/{address}` and "/" for `/@/{address}/`. The difference is worth
 * respecting: a page served at the bare form resolves its relative links against
 * `/@/`, not against itself, so a module serving a page usually redirects the
 * bare form to the trailing slash — see `scriptName`.
 */
export function pathInfo(): string {
  return getEnv("PATH_INFO");
}

/** The raw, undecoded query string, with no leading "?". */
export function queryString(): string {
  return getEnv("QUERY_STRING");
}

/**
 * Where this module is mounted, e.g. `/@/{address}`.
 *
 * It is the request path minus PATH_INFO, so `scriptName() + pathInfo()` is
 * always the path the client asked for. Build self-links from it rather than
 * hardcoding an address: it is also correct behind the `/v1/@/...` alias.
 */
export function scriptName(): string {
  return getEnv("SCRIPT_NAME");
}

/** The full request target, including the query. */
export function requestURI(): string {
  return getEnv("REQUEST_URI");
}

/** Content type of the request body, empty when there was none. */
export function requestContentType(): string {
  return getEnv("CONTENT_TYPE");
}

/** Length of the request body, or -1 when the node did not report one. */
export function requestContentLength(): i32 {
  const raw = getEnv("CONTENT_LENGTH");
  if (raw.length == 0) return -1;
  const parsed = I32.parseInt(raw);
  return parsed < 0 ? -1 : parsed;
}

/**
 * An allowlisted request header, by its ordinary name.
 *
 * The node forwards only a fixed set — `Accept`, `User-Agent`,
 * `Swarm-Postage-Batch-Id` and a handful more — and never `Authorization` or
 * `Cookie`, so an absent value may mean the client did not send it or that the
 * node does not forward it.
 */
export function requestHeader(name: string): string {
  return getEnv("HTTP_" + name.toUpperCase().replaceAll("-", "_"));
}

/** Length of a NUL-terminated C string. */
function cstringLength(ptr: usize): usize {
  let len: usize = 0;
  while (load<u8>(ptr + len) != 0) len++;
  return len;
}
