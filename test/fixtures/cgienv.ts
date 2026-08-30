// Reports the request metadata the node derived, one field per line, so a test
// can assert the whole CGI environment a module actually observes.
import {
  pathInfo,
  queryString,
  requestContentLength,
  requestContentType,
  requestHeader,
  requestMethod,
  requestURI,
  scriptName,
  writeOutputString,
} from "bee-wasm-js/assembly";

export function _start(): void {
  writeOutputString(
    "REQUEST_METHOD=" + requestMethod() + "\n" +
    "SCRIPT_NAME=" + scriptName() + "\n" +
    "PATH_INFO=" + pathInfo() + "\n" +
    "QUERY_STRING=" + queryString() + "\n" +
    "REQUEST_URI=" + requestURI() + "\n" +
    "CONTENT_TYPE=" + requestContentType() + "\n" +
    "CONTENT_LENGTH=" + requestContentLength().toString() + "\n" +
    "accept=" + requestHeader("Accept") + "\n" +
    "batch=" + requestHeader("Swarm-Postage-Batch-Id") + "\n" +
    "authorization=" + requestHeader("Authorization") + "\n"
  );
}
