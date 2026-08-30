// webpage — a module serving more than one URL, with the right content type on
// each.
//
// This is what the request and response halves of the ABI are for. The module
// routes on PATH_INFO and names its own Content-Type, so a browser loading the
// page also loads its stylesheet correctly; without either, a module has one URL
// and its output is typed by whatever the caller happened to ask for.
//
// It makes no host calls, so it runs on a node with node access switched off.

import {
  pathInfo,
  redirect,
  requestMethod,
  scriptName,
  setContentType,
  setHeader,
  setStatus,
  writeOutputString,
} from "bee-wasm-js/assembly";

const STYLE: string = "body{font:16px system-ui;margin:4rem auto;max-width:34rem}";

export function _start(): void {
  const path = pathInfo();

  // At the bare address a relative link resolves against /@/, not against this
  // module, so "style.css" would point at /@/style.css. Sending the browser to
  // the trailing-slash form once fixes every relative URL on the page. The node
  // does not do this for us: /@/{address} is a function invocation, and most
  // modules are not web pages.
  if (path.length == 0) {
    redirect(scriptName() + "/", 308);
    return;
  }

  if (path == "/style.css") {
    setContentType("text/css");
    setHeader("Cache-Control", "max-age=3600");
    writeOutputString(STYLE);
    return;
  }

  if (path == "/") {
    setContentType("text/html; charset=utf-8");
    writeOutputString(
      "<!doctype html><meta charset=utf-8><title>hello from wasm</title>" +
        '<link rel="stylesheet" href="style.css">' +
        "<h1>hello from wasm</h1>" +
        "<p>Served by a WebAssembly module stored on Swarm, " +
        "reached with " + requestMethod() + " at <code>" + scriptName() + "</code>.</p>"
    );
    return;
  }

  setStatus(404);
  setContentType("text/plain; charset=utf-8");
  writeOutputString("no such path: " + path + "\n");
}
