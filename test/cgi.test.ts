/**
 * The request environment, which mirrors `executeEnv` in bee's
 * `pkg/api/execute_env.go`. A module routes on these, so a divergence here means
 * a module that works locally and 404s on a node.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { buildCgiEnv, cgiName, envSize } from "../src/cgi.ts";
import { runLocal } from "../src/index.ts";
import { fixture, text } from "./helpers.ts";

test("header names are mangled the way CGI mangles them", () => {
  assert.equal(cgiName("Accept"), "HTTP_ACCEPT");
  assert.equal(cgiName("Accept-Language"), "HTTP_ACCEPT_LANGUAGE");
  assert.equal(cgiName("Swarm-Postage-Batch-Id"), "HTTP_SWARM_POSTAGE_BATCH_ID");
});

test("the environment is built in bee's order", () => {
  const env = buildCgiEnv({
    method: "GET",
    scriptName: "/@/abc",
    path: "/style.css",
    query: "v=2",
    headers: { Accept: "text/css", "User-Agent": "test" },
    contentLength: 0,
  });

  assert.deepEqual(
    env.map(([name]) => name),
    [
      "REQUEST_METHOD",
      "SCRIPT_NAME",
      "PATH_INFO",
      "QUERY_STRING",
      "REQUEST_URI",
      "CONTENT_LENGTH",
      // Headers come last, sorted, so the block is stable across runs.
      "HTTP_ACCEPT",
      "HTTP_USER_AGENT",
    ]
  );
  assert.equal(new Map(env).get("REQUEST_URI"), "/@/abc/style.css?v=2");
});

test("credential headers never reach the guest", () => {
  const env = new Map(
    buildCgiEnv({
      method: "GET",
      headers: {
        Authorization: "Bearer operator-token",
        Cookie: "session=secret",
        Accept: "text/html",
      },
      // Even asked for explicitly, they are refused.
      allowedHeaders: ["Accept", "Authorization", "Cookie"],
    })
  );

  assert.equal(env.get("HTTP_AUTHORIZATION"), undefined);
  assert.equal(env.get("HTTP_COOKIE"), undefined);
  assert.equal(env.get("HTTP_ACCEPT"), "text/html");
});

test("a value carrying a control character is dropped, not truncated", () => {
  const env = new Map(
    buildCgiEnv({ method: "GET", headers: { "User-Agent": "bad\x00value" } })
  );
  assert.equal(env.get("HTTP_USER_AGENT"), undefined);
});

test("envSize counts the framing WASI uses", () => {
  assert.equal(envSize([["A", "b"]]), 4); // "A" + "b" + "=" + NUL
});

test("a module reads the request through the environment", async () => {
  const result = runLocal(await fixture("cgienv"), {
    method: "POST",
    scriptName: "/@/abc",
    url: "/upload?name=photo.png",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/octet-stream",
      "Swarm-Postage-Batch-Id": "ff".repeat(32),
      Authorization: "Bearer operator-token",
    },
    input: "abc",
    host: null,
  });

  assert.equal(result.status, "ok");
  const fields = new Map(
    text(result.output)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)] as const;
      })
  );

  assert.equal(fields.get("REQUEST_METHOD"), "POST");
  assert.equal(fields.get("SCRIPT_NAME"), "/@/abc");
  assert.equal(fields.get("PATH_INFO"), "/upload");
  assert.equal(fields.get("QUERY_STRING"), "name=photo.png");
  assert.equal(fields.get("REQUEST_URI"), "/@/abc/upload?name=photo.png");
  assert.equal(fields.get("CONTENT_TYPE"), "application/octet-stream");
  assert.equal(fields.get("CONTENT_LENGTH"), "3");
  assert.equal(fields.get("accept"), "application/json");
  assert.equal(fields.get("batch"), "ff".repeat(32));
  // The one the node refuses to forward.
  assert.equal(fields.get("authorization"), "");
});

test("PATH_INFO distinguishes the bare address from a trailing slash", async () => {
  const read = async (path: string) => {
    const result = runLocal(await fixture("cgienv"), { method: "GET", path, host: null });
    const line = text(result.output)
      .split("\n")
      .find((l) => l.startsWith("PATH_INFO="));
    return line?.slice("PATH_INFO=".length);
  };

  // The difference matters: a page served at the bare form resolves its
  // relative links against /@/, not against itself.
  assert.equal(await read(""), "");
  assert.equal(await read("/"), "/");
  assert.equal(await read("/blob/abc"), "/blob/abc");
});
