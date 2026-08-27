/**
 * Shared test plumbing: compiling the fixtures in `fixtures/` and loading the
 * examples the `npm run examples` step produced.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "../src/build.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

const cache = new Map<string, Uint8Array>();

/** Compiles `fixtures/<name>.ts`. Verification is off: some are meant to fail. */
export async function fixture(name: string): Promise<Uint8Array> {
  const cached = cache.get(name);
  if (cached) return cached;
  const { wasm } = await build({
    entry: join(here, "fixtures", `${name}.ts`),
    verify: false,
  });
  cache.set(name, wasm);
  return wasm;
}

/** Loads a built example module. */
export async function example(name: string): Promise<Uint8Array> {
  const key = `example:${name}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const wasm = new Uint8Array(
    await readFile(join(root, "examples", name, "build", "module.wasm"))
  );
  cache.set(key, wasm);
  return wasm;
}

/** A batch id built from a repeated byte, for readable test failures. */
export function batchId(fill = 1): Uint8Array {
  return new Uint8Array(32).fill(fill);
}

/** Concatenates buffers, which most fixture inputs are built from. */
export function concat(...parts: Array<Uint8Array | string>): Uint8Array {
  return new Uint8Array(
    Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part) : Buffer.from(part))))
  );
}

/** Reads a little-endian u32 out of a fixture's fixed-width output. */
export function u32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true);
}

export function text(data: Uint8Array): string {
  return Buffer.from(data).toString("utf8");
}

/**
 * Compiles a fixture with a bare `asc`, without the runtime overrides `build()`
 * adds. This is the module a plain AssemblyScript setup produces, imports from
 * `env` included.
 */
export async function compileRaw(name: string): Promise<Uint8Array> {
  const key = `raw:${name}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const asc = (await import("assemblyscript/asc")).default;
  const emitted = new Map<string, Uint8Array | string>();
  const { error } = await asc.main(
    [join(here, "fixtures", `${name}.ts`), "--outFile", "module.wasm", "--runtime", "stub", "-O3"],
    {
      stdout: asc.createMemoryStream(),
      stderr: asc.createMemoryStream(),
      writeFile: (file, contents) => {
        emitted.set(file, contents);
      },
    }
  );
  if (error) throw error;
  const wasm = emitted.get("module.wasm") as Uint8Array;
  cache.set(key, wasm);
  return wasm;
}
