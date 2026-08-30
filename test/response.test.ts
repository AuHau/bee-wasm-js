/**
 * The response half of the ABI, and the CGI environment.
 *
 * These assert the same numbers bee's own tests do (`pkg/compute/response_test.go`
 * and `pkg/api/execute_env_test.go`). The point of the harness is that a module
 * behaves identically here and on a node, so a divergence in a result code is a
 * harness bug, not a difference of opinion.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { Code, MemoryHost, runLocal } from "../src/index.ts";
import { example, fixture, text, u32 } from "./helpers.ts";

test("a module sets a status and headers", async () => {
  const result = runLocal(await fixture("respheaders"), { method: "GET" });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "body{}");
  assert.equal(result.response?.status, 201);
  assert.deepEqual(result.response?.headers, [
    ["Content-Type", "text/css"],
    ["Cache-Control", "max-age=60"],
    // Repeats are kept rather than collapsed: Link and Vary legitimately repeat.
    ["Link", "</a>; rel=next"],
  ]);
});

test("shaping a response needs no node access", async () => {
  // host: null is a node with node access switched off. The response half causes
  // no node work, so bee defines it there too.
  const result = runLocal(await fixture("respheaders"), { method: "GET", host: null });

  assert.equal(result.status, "ok");
  assert.equal(result.response?.status, 201);
});

test("a module that sets nothing reports no response", async () => {
  // The regression that keeps the change additive: a module written before the
  // response functions existed must look exactly as it always did.
  const result = runLocal(await example("echo"), { method: "GET", input: "x", host: null });

  assert.equal(result.status, "ok");
  assert.equal(result.response, undefined);
});

test("every refusal reports the code bee reports", async () => {
  const result = runLocal(await fixture("respbad"), { method: "GET", host: null });

  assert.equal(result.status, "ok", "nothing may trap");
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => u32(result.output, i * 4)),
    [
      Code.INVALID, // CR/LF in a header name
      Code.DENIED, // forging the node's verdict header
      Code.DENIED, // widening CORS
      Code.DENIED, // setting a cookie
      Code.INVALID, // a 99 status code
      Code.INVALID, // a control character in a value
    ]
  );
  // Every call was refused, so nothing may have been recorded.
  assert.equal(result.response, undefined);
});

test("the header caps stop a flood", async () => {
  const byCount = runLocal(await fixture("respflood"), {
    method: "GET",
    host: null,
    limits: { responseHeaders: 4, responseHeaderBytes: 8192 },
  });
  assert.equal(u32(byCount.output, 0), 4);
  assert.equal(u32(byCount.output, 4), Code.BUDGET_EXHAUSTED);

  // "X-Pad" + "0123456789" is 15 bytes a header, so 45 allows three.
  const byBytes = runLocal(await fixture("respflood"), {
    method: "GET",
    host: null,
    limits: { responseHeaders: 1000, responseHeaderBytes: 45 },
  });
  assert.equal(u32(byBytes.output, 0), 3);
  assert.equal(u32(byBytes.output, 4), Code.BUDGET_EXHAUSTED);
});

test("a trap discards the response but keeps partial output", async () => {
  const result = runLocal(await fixture("resptrap"), { method: "GET", host: null });

  assert.equal(result.status, "trap");
  // The asymmetry is deliberate: partial output is evidence about what went
  // wrong, while a header would be an instruction to follow.
  assert.equal(text(result.output), "part");
  assert.equal(result.response, undefined);
});

test("a nested module may not touch its caller's response", async () => {
  const host = new MemoryHost();

  // Outermost, the same module is allowed.
  const outermost = runLocal(await fixture("respnested"), { method: "GET", host });
  assert.equal(u32(outermost.output, 0), Code.OK);
  assert.deepEqual(outermost.response?.headers, [["X-Depth", "here"]]);

  // Reached through executeModule it is refused: a module fetched from Swarm
  // must not be able to rewrite the content type its caller is serving.
  const address = host.seedBytes(await fixture("respnested"));
  const result = runLocal(await example("nested"), { method: "GET", input: address, host });

  assert.equal(result.status, "ok");
  assert.equal(u32(result.output, 0), Code.DENIED);
  assert.equal(result.response, undefined, "the child set metadata on its caller");
});

test("the webpage example serves each path with its own content type", async () => {
  const wasm = await example("webpage");
  const at = (path: string) => runLocal(wasm, { method: "GET", path, scriptName: "/@/abc", host: null });

  const page = at("/");
  assert.equal(page.status, "ok");
  assert.deepEqual(page.response?.headers, [["Content-Type", "text/html; charset=utf-8"]]);
  assert.match(text(page.output), /<h1>hello from wasm<\/h1>/);

  const style = at("/style.css");
  assert.deepEqual(style.response?.headers, [
    ["Content-Type", "text/css"],
    ["Cache-Control", "max-age=3600"],
  ]);

  const missing = at("/nope");
  assert.equal(missing.response?.status, 404);

  // The bare address redirects so the page's relative links resolve.
  const bare = at("");
  assert.equal(bare.response?.status, 308);
  assert.deepEqual(bare.response?.headers, [["Location", "/@/abc/"]]);
});
