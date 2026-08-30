#!/usr/bin/env node
/**
 * `bee-wasm` — compile a module, run it locally, put it on Swarm, execute it.
 */

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { BeeError, BeeResponseError } from "@ethersphere/bee-js";

import { BuildError, build } from "./build.ts";
import { BeeClient, type ExecuteOptions } from "./client.ts";
import { MemoryHost } from "./harness/host.ts";
import { runLocal } from "./harness/run.ts";
import { fromHex, type ResponseMeta, toHex } from "./types.ts";
import { ModuleVerificationError, checkModule, inspectModule } from "./verify.ts";

const USAGE = `bee-wasm — Swarm WASM modules

  bee-wasm build <entry.ts> [options]      compile AssemblyScript to a module
    -o, --out <file>      output path (default build/module.wasm)
    --text                also emit the WebAssembly text format
    --debug               unoptimized build with debug info
    --entrypoint <name>   verify against this export instead of _start
    --max-memory <bytes>  cap linear memory
    --runtime <name>      stub | minimal | incremental (default stub)

  bee-wasm inspect <module.wasm>           list imports, exports and objections

  bee-wasm run <module.wasm> [options]     run against an in-memory node
    -i, --input <file>    request body ("-" reads stdin)
    --input-hex <hex>     request body given as hex, e.g. a reference
    -m, --method <verb>   REQUEST_METHOD (default POST)
    --url <path?query>    PATH_INFO and QUERY_STRING, e.g. /blob/abc?raw=1
    --script-name <path>  SCRIPT_NAME, where the module is mounted
    --header <name:value> a request header (repeatable)
    --seed <file>         store a file in the in-memory node first
    --batch <hex>         batch id the module may upload with
    --host-calls <n>      host call budget (default 64)
    --host-bytes <n>      host byte budget (default 32 MiB)
    --depth <n>           execution levels, outermost included (default 4)

  bee-wasm upload <module.wasm> [options]  store a module on Swarm
    --bee <url>           node API (default $BEE_API_URL or http://localhost:1633)
    --batch <hex>         postage batch id (default $BEE_POSTAGE_BATCH)

  bee-wasm exec <address> [options]        run a module on a node
    --bee <url>           node API
    -i, --input <file>    request body ("-" reads stdin)
    --input-hex <hex>     request body given as hex, e.g. a reference
    -m, --method <verb>   HTTP method (default POST)
    -o, --out <file>      write the output here instead of stdout
    --path <path>         path after the address, reaching the module as PATH_INFO
    --query <string>      query string
    --header <name:value> a request header (repeatable)
    --accept <type>       application/json | application/octet-stream | text/html
    --entrypoint <name>   Swarm-Wasm-Entrypoint
    --host-calls <n>      Swarm-Wasm-Host-Calls-Limit
    --host-bytes <n>      Swarm-Wasm-Host-Bytes-Limit
    --depth <n>           Swarm-Wasm-Depth-Limit
`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case "build":
      return await buildCommand(rest);
    case "inspect":
      return await inspectCommand(rest);
    case "run":
      return await runCommand(rest);
    case "upload":
      return await uploadCommand(rest);
    case "exec":
      return await execCommand(rest);
    case "help":
    case "--help":
    case "-h":
    case undefined:
      process.stdout.write(USAGE);
      return command === undefined ? 1 : 0;
    default:
      process.stderr.write(`unknown command: ${command}\n\n${USAGE}`);
      return 1;
  }
}

async function buildCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      text: { type: "boolean" },
      debug: { type: "boolean" },
      entrypoint: { type: "string" },
      "max-memory": { type: "string" },
      runtime: { type: "string" },
    },
  });
  const entry = positionals[0];
  if (!entry) {
    process.stderr.write("build: an entry file is required\n");
    return 1;
  }

  const outFile = values.out ?? "build/module.wasm";
  const result = await build({
    entry,
    outFile,
    emitText: values.text,
    debug: values.debug,
    entrypoint: values.entrypoint,
    maxMemory: values["max-memory"] ? Number(values["max-memory"]) : undefined,
    runtime: values.runtime as "stub" | "minimal" | "incremental" | undefined,
  });
  if (result.diagnostics.trim()) process.stderr.write(result.diagnostics);
  process.stdout.write(`${outFile}  ${result.wasm.length} bytes\n`);
  return 0;
}

async function inspectCommand(argv: string[]): Promise<number> {
  const path = argv[0];
  if (!path) {
    process.stderr.write("inspect: a module is required\n");
    return 1;
  }
  const wasm = new Uint8Array(await readFile(path));
  const { imports, exports } = inspectModule(wasm);
  process.stdout.write("imports:\n");
  for (const entry of imports) {
    process.stdout.write(`  ${entry.module}.${entry.name} (${entry.kind})\n`);
  }
  process.stdout.write("exports:\n");
  for (const entry of exports) {
    process.stdout.write(`  ${entry.name} (${entry.kind})\n`);
  }
  const problems = checkModule(wasm);
  if (problems.length === 0) {
    process.stdout.write("the sandbox accepts this module\n");
    return 0;
  }
  process.stdout.write("the sandbox would reject this module:\n");
  for (const problem of problems) process.stdout.write(`  - ${problem}\n`);
  return 1;
}

/** Parses repeated `--header name:value` flags. */
function parseHeaders(flags: string[] | undefined): Record<string, string> | undefined {
  if (!flags?.length) return undefined;
  const headers: Record<string, string> = {};
  for (const flag of flags) {
    const at = flag.indexOf(":");
    if (at < 0) continue;
    headers[flag.slice(0, at).trim()] = flag.slice(at + 1).trim();
  }
  return headers;
}

/**
 * Reports what the module asked for, on stderr so it does not contaminate the
 * output a caller may be piping.
 */
function writeResponseMeta(response: ResponseMeta | undefined): void {
  if (!response) return;
  if (response.status !== undefined) process.stderr.write(`http_status=${response.status}\n`);
  for (const [name, value] of response.headers) {
    process.stderr.write(`header ${name}: ${value}\n`);
  }
}

async function runCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      input: { type: "string", short: "i" },
      "input-hex": { type: "string" },
      method: { type: "string", short: "m" },
      seed: { type: "string", multiple: true },
      batch: { type: "string" },
      "host-calls": { type: "string" },
      "host-bytes": { type: "string" },
      depth: { type: "string" },
      entrypoint: { type: "string" },
      url: { type: "string" },
      "script-name": { type: "string" },
      header: { type: "string", multiple: true },
    },
  });
  const modulePath = positionals[0];
  if (!modulePath) {
    process.stderr.write("run: a module is required\n");
    return 1;
  }

  const host = new MemoryHost(values.batch ? { batches: [values.batch] } : {});
  for (const seed of values.seed ?? []) {
    const data = new Uint8Array(await readFile(seed));
    process.stderr.write(`seeded ${seed} at ${toHex(host.seedBytes(data))}\n`);
  }

  const result = runLocal(new Uint8Array(await readFile(modulePath)), {
    input: values["input-hex"] ? fromHex(values["input-hex"]) : await readInput(values.input),
    method: values.method,
    url: values.url,
    scriptName: values["script-name"],
    headers: parseHeaders(values.header),
    host,
    limits: {
      entrypoint: values.entrypoint,
      hostCalls: values["host-calls"] ? Number(values["host-calls"]) : undefined,
      hostBytes: values["host-bytes"] ? Number(values["host-bytes"]) : undefined,
      depth: values.depth ? Number(values.depth) : undefined,
    },
  });

  if (result.stderr) process.stderr.write(result.stderr);
  process.stderr.write(
    `status=${result.status} host_calls=${result.hostCallsUsed} host_bytes=${result.hostBytesUsed}` +
      (result.trapMessage ? ` trap=${result.trapMessage}` : "") +
      "\n"
  );
  writeResponseMeta(result.response);
  process.stdout.write(result.output);
  return result.status === "ok" ? 0 : 1;
}

async function uploadCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { bee: { type: "string" }, batch: { type: "string" } },
  });
  const path = positionals[0];
  if (!path) {
    process.stderr.write("upload: a module is required\n");
    return 1;
  }
  const batchId = values.batch ?? process.env["BEE_POSTAGE_BATCH"];
  if (!batchId) {
    process.stderr.write("upload: --batch or $BEE_POSTAGE_BATCH is required\n");
    return 1;
  }
  const client = new BeeClient({ url: nodeUrl(values.bee), batchId });
  const reference = await client.uploadModule(new Uint8Array(await readFile(path)));
  process.stdout.write(`${reference}\n`);
  return 0;
}

async function execCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      bee: { type: "string" },
      input: { type: "string", short: "i" },
      "input-hex": { type: "string" },
      method: { type: "string", short: "m" },
      out: { type: "string", short: "o" },
      entrypoint: { type: "string" },
      "host-calls": { type: "string" },
      "host-bytes": { type: "string" },
      depth: { type: "string" },
      path: { type: "string" },
      query: { type: "string" },
      header: { type: "string", multiple: true },
      accept: { type: "string" },
    },
  });
  const address = positionals[0];
  if (!address) {
    process.stderr.write("exec: a module address is required\n");
    return 1;
  }

  const client = new BeeClient({ url: nodeUrl(values.bee) });
  const result = await client.execute(address, {
    input: values["input-hex"] ? fromHex(values["input-hex"]) : await readInput(values.input),
    method: values.method,
    path: values.path,
    query: values.query,
    headers: parseHeaders(values.header),
    accept: values.accept as ExecuteOptions["accept"],
    entrypoint: values.entrypoint,
    hostCalls: values["host-calls"] ? Number(values["host-calls"]) : undefined,
    hostBytes: values["host-bytes"] ? Number(values["host-bytes"]) : undefined,
    depth: values.depth ? Number(values.depth) : undefined,
  });

  process.stderr.write(
    `status=${result.status}` + (result.trapMessage ? ` trap=${result.trapMessage}` : "") + "\n"
  );
  writeResponseMeta(result.response);
  if (values.out) await writeFile(values.out, result.output);
  else process.stdout.write(result.output);
  return result.status === "ok" ? 0 : 1;
}

function nodeUrl(flag: string | undefined): string {
  return flag ?? process.env["BEE_API_URL"] ?? "http://localhost:1633";
}

/** Reads a request body from a file, from stdin for "-", or nothing. */
async function readInput(path: string | undefined): Promise<Uint8Array | undefined> {
  if (!path) return undefined;
  if (path === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return new Uint8Array(Buffer.concat(chunks));
  }
  return new Uint8Array(await readFile(path));
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (err) {
  if (err instanceof ModuleVerificationError || err instanceof BuildError) {
    process.stderr.write(`${err.message}\n`);
  } else if (err instanceof BeeResponseError) {
    const prefix = err.status === undefined ? "node request failed" : `node returned ${err.status}`;
    process.stderr.write(`${prefix}: ${err.message}\n`);
  } else if (err instanceof BeeError) {
    process.stderr.write(`${err.message}\n`);
  } else {
    process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
  }
  process.exitCode = 1;
}
