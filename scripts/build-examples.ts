/**
 * Builds every example into `examples/<name>/build/module.wasm`, which is what
 * the tests load. Run it with `npm run examples`.
 */

import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "../src/build.ts";

const examplesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");

const names = (await readdir(examplesDir, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

for (const name of names) {
  const entry = join(examplesDir, name, "assembly", "index.ts");
  const outFile = join(examplesDir, name, "build", "module.wasm");
  const result = await build({ entry, outFile, emitText: true });
  if (result.diagnostics.trim()) console.error(result.diagnostics);
  console.log(`${name.padEnd(12)} ${String(result.wasm.length).padStart(6)} bytes\n`);
}
