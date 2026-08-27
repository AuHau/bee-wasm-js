/**
 * Compiles an AssemblyScript module into a WASM binary the sandbox accepts.
 *
 * Two things make this more than a call to `asc`:
 *
 *   - AssemblyScript's runtime imports abort, seed and trace from a module named
 *     `env`, which the sandbox rejects outright. They are redirected to this
 *     package's WASI-based implementations with `--use`.
 *   - the result is verified against the sandbox's import rules, so a module
 *     that would come back `invalid-module` from a node fails the build instead.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import asc from "assemblyscript/asc";

import { verifyModule } from "./verify.ts";

/** Qualified names of the runtime replacements shipped in `assembly/`. */
export const DEFAULT_RUNTIME_MODULE = "~lib/bee-wasm-js/assembly/runtime";

/** Page size of a WebAssembly memory. */
const WASM_PAGE_SIZE = 65536;

export interface BuildOptions {
  /** Entry file, e.g. `assembly/index.ts`. */
  entry: string;
  /** Where to write the binary. Omit to build in memory only. */
  outFile?: string;
  /** Optimize for size (`-O3 -Oz` equivalent). Default true. */
  optimize?: boolean;
  /** Emit debug info and skip optimization. */
  debug?: boolean;
  /**
   * AssemblyScript runtime. `stub` is a bump allocator that never frees, which
   * suits a module that runs once and exits. Default `stub`.
   */
  runtime?: "stub" | "minimal" | "incremental";
  /** Cap on linear memory, in bytes. Rounded up to whole pages. */
  maxMemory?: number;
  /** Export invoked instead of `_start`; only affects verification. */
  entrypoint?: string;
  /** Also emit the text format next to the binary. */
  emitText?: boolean;
  /** Base directory for module resolution. Default `process.cwd()`. */
  baseDir?: string;
  /**
   * Where the abort/seed/trace replacements live. Change it only when this
   * package is not installed under the name `bee-wasm-js`, e.g. when the guest
   * imports the library through a relative path.
   */
  runtimeModule?: string;
  /** Extra arguments passed straight to `asc`. */
  ascArgs?: string[];
  /** Verify the result against the sandbox's rules. Default true. */
  verify?: boolean;
}

export interface BuildResult {
  wasm: Uint8Array;
  /** Text format, when `emitText` was set. */
  wat?: string;
  /** Anything `asc` printed. Warnings land here. */
  diagnostics: string;
}

/** Compiles `options.entry`, returning the binary. */
export async function build(options: BuildOptions): Promise<BuildResult> {
  const runtimeModule = options.runtimeModule ?? DEFAULT_RUNTIME_MODULE;

  const argv = [
    options.entry,
    "--outFile",
    "module.wasm",
    "--runtime",
    options.runtime ?? "stub",
  ];
  if (options.emitText) argv.push("--textFile", "module.wat");
  if (options.debug) argv.push("--debug");
  else if (options.optimize !== false) argv.push("-O3", "--shrinkLevel", "1");
  if (options.maxMemory) {
    argv.push("--maximumMemory", String(Math.ceil(options.maxMemory / WASM_PAGE_SIZE)));
  }
  if (options.baseDir) argv.push("--baseDir", options.baseDir);
  if (options.ascArgs) argv.push(...options.ascArgs);

  // The sandbox allows no `env` module, so AssemblyScript's runtime imports are
  // redirected into this package's WASI-based implementations.
  let compiled = await runAsc([...argv, ...useFlags(runtimeModule)]);
  if (compiled.error && missingRuntimeModule(compiled.diagnostics, runtimeModule)) {
    // The module never imports this library, so `~lib/bee-wasm-js` is not part of
    // its compilation and the replacements have nothing to bind to. Drop the
    // imports instead: an abort becomes a bare trap, with no message, which is
    // all a module without the library could have had anyway.
    compiled = await runAsc([...argv, ...useFlags(null)]);
  }
  if (compiled.error) {
    throw new BuildError(
      `${compiled.error.message}\n${compiled.diagnostics}`.trim(),
      compiled.diagnostics
    );
  }

  const wasm = compiled.emitted.get("module.wasm");
  if (!(wasm instanceof Uint8Array)) {
    throw new BuildError("asc produced no binary", compiled.diagnostics);
  }
  const wat = compiled.emitted.get("module.wat");

  if (options.verify !== false) {
    verifyModule(wasm, { entrypoint: options.entrypoint });
  }

  if (options.outFile) {
    const target = resolve(options.outFile);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, wasm);
    if (typeof wat === "string") {
      await writeFile(target.replace(/\.wasm$/, "") + ".wat", wat);
    }
  }

  return {
    wasm,
    wat: typeof wat === "string" ? wat : undefined,
    diagnostics: compiled.diagnostics,
  };
}

/** `--use` arguments binding AssemblyScript's runtime imports. */
function useFlags(runtimeModule: string | null): string[] {
  return ["abort", "seed", "trace"].flatMap((name) => [
    "--use",
    runtimeModule ? `${name}=${runtimeModule}/${name}` : `${name}=`,
  ]);
}

/** True when asc failed only because the replacements were not in the graph. */
function missingRuntimeModule(diagnostics: string, runtimeModule: string): boolean {
  return diagnostics.includes("AS111") && diagnostics.includes(`${runtimeModule}/abort`);
}

interface AscRun {
  error: Error | null;
  diagnostics: string;
  emitted: Map<string, Uint8Array | string>;
}

/** Runs asc in-process, capturing what it emits and prints. */
async function runAsc(argv: string[]): Promise<AscRun> {
  const emitted = new Map<string, Uint8Array | string>();
  const stdout = asc.createMemoryStream();
  const stderr = asc.createMemoryStream();
  const { error } = await asc.main(argv, {
    stdout,
    stderr,
    writeFile(name, contents) {
      emitted.set(name, contents);
    },
  });
  return { error, diagnostics: stderr.toString(), emitted };
}

/** Raised when `asc` could not produce a binary. */
export class BuildError extends Error {
  readonly diagnostics: string;

  constructor(message: string, diagnostics: string) {
    super(message);
    this.name = "BuildError";
    this.diagnostics = diagnostics;
  }
}
