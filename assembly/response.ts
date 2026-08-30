// Shaping the HTTP response.
//
// By default the node decides: the status comes from the execution verdict and
// the content type from the caller's Accept header. A module serving a web page
// needs both itself — a stylesheet is not text/html because the browser asked
// for text/html.
//
// These calls cause no node work, so they cost nothing from the host-call budget
// and work even on a node with node access switched off. They do have their own
// bounds, and a few names are refused; see `Code` for what comes back.
//
// Two rules to keep in mind:
//
//   - only the outermost execution has a response. A module reached through
//     `executeModule` gets DENIED, because a fetched module must not be able to
//     rewrite its caller's content type.
//   - only a clean run commits. A module that traps sets no headers, exactly as
//     it stores nothing.

import {
  Code,
  MAX_HEADER_NAME_LENGTH,
  MAX_HEADER_VALUE_LENGTH,
  swarm_response_header,
  swarm_response_status,
} from "./abi";

/**
 * Sets the HTTP status code. The last call wins.
 *
 * Returns INVALID outside 200-599 — 1xx is refused because an informational
 * status desynchronises the connection — and DENIED when nested.
 */
export function setStatus(code: i32): Code {
  return <Code>swarm_response_status(<u32>code);
}

/**
 * Appends a response header.
 *
 * The first value for a name replaces whatever the node negotiated and further
 * ones accumulate, so a module can both override `Content-Type` and send several
 * `Link` headers.
 *
 * Returns INVALID for a malformed name or a value carrying a control character,
 * DENIED for a name the guest may not set, and BUDGET_EXHAUSTED once the header
 * count or byte cap is spent.
 */
export function setHeader(name: string, value: string): Code {
  const encodedName = Uint8Array.wrap(String.UTF8.encode(name));
  const encodedValue = Uint8Array.wrap(String.UTF8.encode(value));

  // Refuse locally what the node would refuse anyway, so an over-long field is
  // the same INVALID here as there rather than a surprise on deployment.
  if (encodedName.length == 0 || encodedName.length > MAX_HEADER_NAME_LENGTH) return Code.INVALID;
  if (encodedValue.length > MAX_HEADER_VALUE_LENGTH) return Code.INVALID;

  return <Code>swarm_response_header(
    encodedName.dataStart,
    <u32>encodedName.length,
    encodedValue.dataStart,
    <u32>encodedValue.length
  );
}

/** Sets `Content-Type`, which is the header nearly every response needs. */
export function setContentType(value: string): Code {
  return setHeader("Content-Type", value);
}

/**
 * Redirects.
 *
 * 303 is the default because the common case is answering a POST: it tells the
 * browser to follow with a GET, so a reload does not repeat the upload.
 */
export function redirect(location: string, code: i32 = 303): Code {
  const result = setHeader("Location", location);
  if (result != Code.OK) return result;
  return setStatus(code);
}
