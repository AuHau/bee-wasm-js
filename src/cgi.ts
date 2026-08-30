/**
 * The request environment bee derives, reproduced exactly.
 *
 * A module reads its request through CGI variables — `PATH_INFO`,
 * `QUERY_STRING`, the allowlisted headers as `HTTP_*` — so the harness has to
 * build the same block the node does, in the same order, or a module would
 * behave differently locally than it does on a node. The derivation this mirrors
 * is `executeEnv` in bee's `pkg/api/execute_env.go`.
 *
 * The order matters and is not incidental: a guest can observe it through
 * `environ_get`, so it is fixed rather than left to object-key iteration.
 */

import { REQUEST_HEADER_ALLOWLIST } from "./types.ts";

/** One environment entry, as the guest sees it. */
export type EnvVar = [name: string, value: string];

/**
 * Request headers that are never forwarded, whatever an operator configures.
 * Authorization together with the CORS credentials the node allows would mean
 * handing an untrusted module the operator's token.
 */
export const FORBIDDEN_REQUEST_HEADERS = [
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
] as const;

/** Longest header value forwarded. A longer one is dropped, never truncated. */
export const MAX_REQUEST_HEADER_VALUE_LENGTH = 4 * 1024;

/** Default cap on the whole environment. Bee answers 431 beyond it. */
export const DEFAULT_MAX_ENV_BYTES = 16 * 1024;

export interface CgiOptions {
  /** REQUEST_METHOD. Omitted from the environment entirely when empty. */
  method?: string;
  /** The mount point, e.g. `/@/{address}`. */
  scriptName?: string;
  /** The path after the address: "" for the bare form, "/" for a bare slash. */
  path?: string;
  /** The raw, undecoded query, with no leading "?". */
  query?: string;
  /** The full request target. Derived from the above when omitted. */
  requestUri?: string;
  /** Request headers. Only the allowlisted ones reach the guest. */
  headers?: Record<string, string | string[]>;
  /** Body length, for CONTENT_LENGTH. */
  contentLength?: number;
  /** Request headers the node forwards. Defaults to bee's built-in list. */
  allowedHeaders?: readonly string[];
}

/** CGI's mangling: Accept-Language becomes HTTP_ACCEPT_LANGUAGE. */
export function cgiName(header: string): string {
  return "HTTP_" + header.toUpperCase().replaceAll("-", "_");
}

/**
 * Builds the environment bee would hand a module for this request.
 *
 * REQUEST_METHOD comes first, then the request-derived variables in bee's order,
 * then the allowlisted headers sorted by name.
 */
export function buildCgiEnv(options: CgiOptions = {}): EnvVar[] {
  const {
    method,
    scriptName = "",
    path = "",
    query = "",
    headers = {},
    contentLength,
    allowedHeaders = REQUEST_HEADER_ALLOWLIST,
  } = options;

  const env: EnvVar[] = [];
  if (method) env.push(["REQUEST_METHOD", method]);

  env.push(["SCRIPT_NAME", scriptName]);
  env.push(["PATH_INFO", path]);
  env.push(["QUERY_STRING", query]);
  env.push(["REQUEST_URI", options.requestUri ?? scriptName + path + (query ? `?${query}` : "")]);

  // Per CGI these describe the body and are not repeated as HTTP_*.
  const contentType = headerValue(headers, "content-type");
  if (contentType) env.push(["CONTENT_TYPE", contentType]);
  if (contentLength !== undefined) env.push(["CONTENT_LENGTH", String(contentLength)]);

  const forwarded: EnvVar[] = [];
  for (const name of allowedHeaders) {
    if ((FORBIDDEN_REQUEST_HEADERS as readonly string[]).includes(name.toLowerCase())) continue;
    const value = headerValue(headers, name);
    if (value === undefined) continue;
    if (value.length > MAX_REQUEST_HEADER_VALUE_LENGTH) continue;
    forwarded.push([cgiName(name), value]);
  }
  forwarded.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  // A control character has no meaning in an environment block, and a NUL would
  // truncate it outright.
  return [...env, ...forwarded].filter(([, value]) => !/[\x00-\x1f\x7f]/.test(value));
}

/** Bytes an environment block occupies, counting WASI's "name=value\0" framing. */
export function envSize(env: readonly EnvVar[]): number {
  return env.reduce((total, [name, value]) => total + name.length + value.length + 2, 0);
}

/** Reads a header case-insensitively, joining repeats the way bee does. */
function headerValue(
  headers: Record<string, string | string[]>,
  name: string
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    return Array.isArray(value) ? value.join(", ") : value;
  }
  return undefined;
}
