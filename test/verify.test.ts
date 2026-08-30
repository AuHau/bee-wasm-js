import assert from "node:assert/strict";
import { test } from "node:test";

import { checkModule, inspectModule, verifyModule } from "../src/verify.ts";
import { ModuleVerificationError } from "../src/verify.ts";
import { compileRaw, example, fixture } from "./helpers.ts";

test("accepts a module that only imports wasi and swarm", async () => {
  assert.deepEqual(checkModule(await example("transform")), []);
});

test("rejects the env.abort import assemblyscript emits by default", async () => {
  // Compiled without the runtime overrides `build()` normally passes, which is
  // exactly the module a plain `asc` invocation produces.
  const problems = checkModule(await compileRaw("aborts"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /imports "env\.abort"/);
  assert.match(problems[0]!, /--use abort=/);
});

test("build() removes the env import", async () => {
  assert.deepEqual(checkModule(await fixture("aborts")), []);
});

test("rejects an import from a module the sandbox does not provide", async () => {
  const problems = checkModule(await fixture("badimport"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /custom\.do_something/);
});

test("rejects a swarm function the host module does not define", async () => {
  const problems = checkModule(await fixture("unknownswarm"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /unknown function "swarm\.swarm_teleport"/);
});

test("rejects a swarm import when node access is unavailable", async () => {
  const problems = checkModule(await example("transform"), { hostAvailable: false });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /node access is not available/);
});

test("requires the WASI command entrypoint", async () => {
  const problems = checkModule(await fixture("noentry"));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /does not export "_start"/);
});

test("accepts a named entrypoint instead of _start", async () => {
  const problems = checkModule(await fixture("noentry"), { entrypoint: "run" });
  assert.deepEqual(problems, []);
});

test("reports a wasi function the harness does not implement", async () => {
  const problems = checkModule(await example("echo"), { wasiFunctions: ["fd_write"] });
  assert.ok(problems.some((problem) => /does not implement/.test(problem)));
});

test("verifyModule rejects bytes that are not a module at all", () => {
  assert.throws(
    () => verifyModule(new Uint8Array([0, 1, 2, 3])),
    (err: unknown) =>
      err instanceof ModuleVerificationError &&
      /not a valid WebAssembly module/.test(err.problems[0] ?? "")
  );
});

test("inspectModule reports imports and exports", async () => {
  const { imports, exports } = inspectModule(await example("upload"));
  assert.ok(imports.some((entry) => entry.module === "swarm" && entry.name === "swarm_bytes_put"));
  assert.ok(exports.some((entry) => entry.name === "_start" && entry.kind === "function"));
  assert.ok(exports.some((entry) => entry.name === "memory" && entry.kind === "memory"));
});

test("accepts the response functions when node access is unavailable", async () => {
  // Shaping a response causes no node work, so bee defines those two functions
  // whether or not it has a host. A module that only sets a Content-Type must
  // therefore verify clean against a node with node access switched off.
  const problems = checkModule(await fixture("respheaders"), { hostAvailable: false });
  assert.deepEqual(problems, []);
});

test("still rejects the data functions when node access is unavailable", async () => {
  const problems = checkModule(await fixture("respbad"), { hostAvailable: false });
  assert.deepEqual(problems, []);

  const reaching = checkModule(await example("upload"), { hostAvailable: false });
  assert.equal(reaching.length, 1);
  assert.match(reaching[0]!, /node access is not available/);
});
