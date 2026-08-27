import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { BeeResponseError } from "@ethersphere/bee-js";

import { BeeClient } from "../src/client.ts";
import { text } from "./helpers.ts";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Uint8Array | undefined;
}

/**
 * Replaces the global fetch — the one bee-js reaches for — with one that
 * records the request and answers with a canned response. Restored when the
 * test ends.
 */
function stubFetch(t: TestContext, response: Response): { calls: Captured[] } {
  const calls: Captured[] = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value;
    }
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers,
      body: init?.body ? new Uint8Array(init.body as ArrayBuffer) : undefined,
    });
    return response.clone();
  }) as unknown as typeof globalThis.fetch;
  return { calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

test("uploads a module with a postage batch", async (t) => {
  const stub = stubFetch(t, json({ reference: "ab".repeat(32) }, 201));
  const client = new BeeClient({ url: "http://node:1633/", batchId: "cd".repeat(32) });

  const reference = await client.uploadModule(new Uint8Array([0, 97, 115, 109]));

  assert.equal(reference, "ab".repeat(32));
  assert.equal(stub.calls[0]!.url, "http://node:1633/bytes");
  assert.equal(stub.calls[0]!.method, "POST");
  assert.equal(stub.calls[0]!.headers["swarm-postage-batch-id"], "cd".repeat(32));
  assert.equal(stub.calls[0]!.headers["swarm-deferred-upload"], "true");
});

test("downloads bytes through bee-js", async (t) => {
  const stub = stubFetch(t, new Response(Buffer.from("stored")));
  const client = new BeeClient({ url: "http://node:1633" });

  const data = await client.downloadBytes("ab".repeat(32));

  assert.equal(text(data), "stored");
  assert.equal(stub.calls[0]!.url, `http://node:1633/bytes/${"ab".repeat(32)}`);
});

test("maps limits onto the Swarm-Wasm headers", async (t) => {
  const stub = stubFetch(
    t,
    json({ status: "ok", output: Buffer.from("done").toString("base64"), fuelConsumed: 0 })
  );
  const client = new BeeClient({ url: "http://node:1633" });

  const result = await client.execute("ab".repeat(32), {
    input: "input",
    method: "PATCH",
    entrypoint: "run",
    hostCalls: 8,
    hostBytes: 1024,
    depth: 2,
    fuel: 5,
    memory: 65536,
  });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "done");
  const call = stub.calls[0]!;
  assert.equal(call.url, `http://node:1633/@/${"ab".repeat(32)}`);
  assert.equal(call.method, "PATCH");
  assert.equal(call.headers["swarm-wasm-entrypoint"], "run");
  assert.equal(call.headers["swarm-wasm-host-calls-limit"], "8");
  assert.equal(call.headers["swarm-wasm-host-bytes-limit"], "1024");
  assert.equal(call.headers["swarm-wasm-depth-limit"], "2");
  assert.equal(call.headers["swarm-wasm-fuel-limit"], "5");
  assert.equal(call.headers["swarm-wasm-memory-limit"], "65536");
  assert.equal(call.headers["accept"], "application/json");
});

test("returns a program verdict rather than throwing", async (t) => {
  // bee answers a trap with 400 carrying the same envelope a 200 does.
  stubFetch(
    t,
    json(
      { status: "trap", output: null, fuelConsumed: 0, trapMessage: "unreachable" },
      400,
      { "swarm-wasm-status": "trap" }
    )
  );
  const client = new BeeClient({ url: "http://node:1633" });

  const result = await client.execute("ab".repeat(32));

  assert.equal(result.status, "trap");
  assert.equal(result.httpStatus, 400);
  assert.equal(result.trapMessage, "unreachable");
  assert.equal(result.output.length, 0);
});

test("throws when the node itself refuses", async (t) => {
  stubFetch(t, json({ message: "module not found", code: 404 }, 404));
  const client = new BeeClient({ url: "http://node:1633" });

  await assert.rejects(
    () => client.execute("ab".repeat(32)),
    (err: unknown) =>
      err instanceof BeeResponseError && err.status === 404 && /module not found/.test(err.message)
  );
});

test("reads the raw output when a binary representation is asked for", async (t) => {
  const stub = stubFetch(
    t,
    new Response(Buffer.from("raw bytes"), {
      status: 200,
      headers: { "swarm-wasm-status": "ok", "content-type": "application/octet-stream" },
    })
  );
  const client = new BeeClient({ url: "http://node:1633" });

  const result = await client.execute("ab".repeat(32), { accept: "application/octet-stream" });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "raw bytes");
  assert.equal(stub.calls[0]!.headers["accept"], "application/octet-stream");
});

test("sends no body on a GET", async (t) => {
  const stub = stubFetch(t, json({ status: "ok", output: null, fuelConsumed: 0 }));
  const client = new BeeClient({ url: "http://node:1633" });

  await client.execute("ab".repeat(32), { method: "GET", input: "ignored" });

  assert.equal(stub.calls[0]!.body, undefined);
});
