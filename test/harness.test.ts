import assert from "node:assert/strict";
import { test } from "node:test";

import { MemoryHost, type SwarmHost } from "../src/harness/host.ts";
import { runLocal } from "../src/harness/run.ts";
import { Code, toHex } from "../src/types.ts";
import { batchId, concat, example, fixture, text, u32 } from "./helpers.ts";

test("runs a module with no host calls", async () => {
  const result = runLocal(await example("echo"), { input: "hello", method: "GET" });
  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "GET hello");
  assert.equal(result.hostCallsUsed, 0);
});

test("reads data back through the host", async () => {
  const host = new MemoryHost();
  const reference = host.seedBytes("swarm");
  const result = runLocal(await example("transform"), { input: reference, host });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "SWARM");
  assert.equal(result.hostCallsUsed, 1, "a payload under the hint costs one call");
  assert.equal(result.hostBytesUsed, 5);
});

test("retries a read that did not fit the buffer", async () => {
  const host = new MemoryHost();
  const payload = "x".repeat(10_000);
  const reference = host.seedBytes(payload);
  const result = runLocal(await example("transform"), { input: reference, host });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "X".repeat(10_000));
  assert.equal(result.hostCallsUsed, 2, "the probe costs a call, the payload is charged once");
  assert.equal(result.hostBytesUsed, 10_000);
});

test("hands a refusal to the module instead of trapping", async () => {
  const result = runLocal(await example("transform"), {
    input: new Uint8Array(32).fill(9),
    host: new MemoryHost(),
  });
  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "error: not found");
  assert.match(result.stderr, /NOT_FOUND/);
});

test("commits an upload when the execution succeeds", async () => {
  const host = new MemoryHost();
  const result = runLocal(await example("upload"), {
    input: concat(batchId(), "stored by a module"),
    host,
  });

  assert.equal(result.status, "ok");
  assert.equal(result.output.length, 32);
  assert.equal(text(host.bytes(result.output)!), "stored by a module");
});

test("drops an upload when the module traps", async () => {
  const host = new MemoryHost();
  const result = runLocal(await fixture("puttrap"), {
    input: concat(batchId(), "never committed"),
    host,
  });

  assert.equal(result.status, "trap");
  assert.equal(host.store.size, 0, "a trapped execution leaves nothing behind");
  assert.equal(host.pending.size, 0);
});

test("refuses a second postage batch in one execution", async () => {
  const result = runLocal(await fixture("twobatches"), {
    input: concat(batchId(1), batchId(2), "payload"),
    host: new MemoryHost(),
  });

  assert.equal(result.status, "ok");
  assert.equal(u32(result.output, 0), Code.OK);
  assert.equal(u32(result.output, 4), Code.DENIED);
});

test("stops a module at the host call budget", async () => {
  const host = new MemoryHost();
  const reference = host.seedBytes("small");
  const result = runLocal(await fixture("hostcalls"), {
    input: reference,
    host,
    limits: { hostCalls: 5 },
  });

  assert.equal(u32(result.output, 0), 5, "five calls succeed");
  assert.equal(u32(result.output, 4), Code.BUDGET_EXHAUSTED);
  assert.equal(result.hostCallsUsed, 5);
});

test("stops a module at the host byte budget", async () => {
  const host = new MemoryHost();
  const reference = host.seedBytes("x".repeat(100));
  const result = runLocal(await fixture("hostcalls"), {
    input: reference,
    host,
    limits: { hostBytes: 8 },
  });

  assert.equal(u32(result.output, 0), 0, "the payload never fits the budget");
  assert.equal(u32(result.output, 4), Code.BUDGET_EXHAUSTED);
});

test("runs a nested module and returns its output", async () => {
  const host = new MemoryHost();
  const child = host.seedBytes(await example("echo"));
  const result = runLocal(await example("nested"), {
    input: concat(child, "from the parent"),
    host,
    method: "PUT",
  });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "PUT from the parent");
});

test("shares the budget with nested executions", async () => {
  const host = new MemoryHost();
  const child = host.seedBytes(await example("echo"));
  const result = runLocal(await example("nested"), {
    input: concat(child, "input"),
    host,
  });

  // One call fetches the child module and delivers its output; the bytes cover
  // the module, the input and the output.
  assert.equal(result.hostCallsUsed, 1);
  assert.ok(result.hostBytesUsed > (await example("echo")).length);
});

test("refuses to nest past the depth limit", async () => {
  const host = new MemoryHost();
  const child = host.seedBytes(await example("echo"));
  const result = runLocal(await example("nested"), {
    input: concat(child, "input"),
    host,
    limits: { depth: 1 },
  });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "error: BUDGET_EXHAUSTED");
});

test("reports a nested module that is not a module", async () => {
  const host = new MemoryHost();
  const child = host.seedBytes(new Uint8Array([1, 2, 3, 4]));
  const result = runLocal(await example("nested"), { input: concat(child, ""), host });

  assert.equal(result.status, "ok");
  assert.equal(text(result.output), "error: EXEC_FAILED");
});

test("rejects a module that reaches for the node when node access is off", async () => {
  const result = runLocal(await example("transform"), {
    input: new Uint8Array(32),
    host: null,
  });
  assert.equal(result.status, "invalid-module");
  assert.match(result.trapMessage!, /node access is not available/);
});

test("never turns a node-local failure into a program verdict", async () => {
  const brokenHost: SwarmHost = {
    bytesGet() {
      throw new Error("the storer is on fire");
    },
    bytesPut() {
      throw new Error("unused");
    },
    chunkGet() {
      throw new Error("unused");
    },
    chunkPut() {
      throw new Error("unused");
    },
  };

  const result = runLocal(await example("transform"), {
    input: new Uint8Array(32).fill(3),
    host: brokenHost,
  });
  assert.equal(result.status, "host-error");
  assert.match(result.trapMessage!, /on fire/);
});

test("MemoryHost splits and rejoins data larger than a chunk", () => {
  const host = new MemoryHost();
  const payload = new Uint8Array(20_000).map((_, i) => i % 251);
  const reference = host.seedBytes(payload);

  assert.equal(reference.length, 32);
  assert.deepEqual(host.bytes(reference), payload);
  assert.ok(host.store.size > 5, "one root chunk plus its leaves");
});

test("MemoryHost round-trips a single chunk verbatim", () => {
  const host = new MemoryHost();
  const chunk = concat(new Uint8Array(8), "chunk payload");
  const address = host.seedChunk(chunk);
  assert.deepEqual(host.chunk(toHex(address)), chunk);
});
