/**
 * The sandbox's import rules, applied before a module ever leaves your machine.
 *
 * Bee rejects an unsatisfiable import up front so it is a deterministic verdict
 * on the module (`invalid-module`) rather than a link failure surfacing as a
 * trap — see `checkImports` in `pkg/compute/wazero.go`. Running the same rules
 * at build time turns that verdict into an error message with a fix.
 *
 * One rule here is stricter than bee's: the exported memory. Bee does not
 * require one, but a module without it is useless — see the message below.
 */

import {
  SWARM_EXPORTS,
  SWARM_HOST_EXPORTS,
  SWARM_MODULE,
  SWARM_RESPONSE_EXPORTS,
  WASI_ENTRYPOINT,
  WASI_MODULE,
} from "./types.ts";

/** What a module asks of, and offers to, its environment. */
export interface ModuleInterface {
  imports: WebAssembly.ModuleImportDescriptor[];
  exports: WebAssembly.ModuleExportDescriptor[];
}

export interface VerifyOptions {
  /** Export invoked instead of `_start` (the `Swarm-Wasm-Entrypoint` header). */
  entrypoint?: string;
  /** Whether the `swarm` host module is available. False mirrors a node with
   *  node access switched off, where any swarm import is invalid. */
  hostAvailable?: boolean;
  /** When given, WASI imports outside this set are reported as unsupported.
   *  The local harness passes what it implements; bee provides all of preview1. */
  wasiFunctions?: readonly string[];
}

/** Raised when a module would be rejected by the sandbox. */
export class ModuleVerificationError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`module would be rejected by the sandbox:\n  - ${problems.join("\n  - ")}`);
    this.name = "ModuleVerificationError";
    this.problems = problems;
  }
}

/** Reads a module's import and export lists. */
export function inspectModule(wasm: Uint8Array | ArrayBuffer): ModuleInterface {
  let module: WebAssembly.Module;
  try {
    module = new WebAssembly.Module(wasm as BufferSource);
  } catch (err) {
    throw new ModuleVerificationError([
      `not a valid WebAssembly module: ${(err as Error).message}`,
    ]);
  }
  return {
    imports: WebAssembly.Module.imports(module),
    exports: WebAssembly.Module.exports(module),
  };
}

/**
 * Lists everything the sandbox would object to. Empty means the module links.
 */
export function checkModule(
  wasm: Uint8Array | ArrayBuffer,
  options: VerifyOptions = {}
): string[] {
  const hostAvailable = options.hostAvailable ?? true;
  let module: ModuleInterface;
  try {
    module = inspectModule(wasm);
  } catch (err) {
    // Bytes that are not a module at all are an objection like any other, so a
    // caller gets one list to report rather than an exception to special-case.
    if (err instanceof ModuleVerificationError) return err.problems;
    throw err;
  }
  const { imports, exports } = module;
  const problems: string[] = [];

  for (const imported of imports) {
    if (imported.kind === "memory") {
      problems.push(
        `imports memory "${imported.module}.${imported.name}": importing memory is not supported, define and export one instead`
      );
      continue;
    }
    switch (imported.module) {
      case WASI_MODULE:
        if (options.wasiFunctions && !options.wasiFunctions.includes(imported.name)) {
          problems.push(
            `imports "${WASI_MODULE}.${imported.name}", which this harness does not implement (bee provides all of preview1, so this module may still run on a node)`
          );
        }
        break;
      case SWARM_MODULE:
        // The response half causes no node work, so bee defines it whether or
        // not node access is available.
        if (isSwarmExport(SWARM_RESPONSE_EXPORTS, imported.name)) break;
        if (!hostAvailable) {
          problems.push(
            isSwarmExport(SWARM_HOST_EXPORTS, imported.name)
              ? `imports "${SWARM_MODULE}.${imported.name}" but node access is not available`
              : `imports unknown function "${SWARM_MODULE}.${imported.name}"; the host module defines ${SWARM_EXPORTS.join(", ")}`
          );
        } else if (!isSwarmExport(SWARM_HOST_EXPORTS, imported.name)) {
          problems.push(
            `imports unknown function "${SWARM_MODULE}.${imported.name}"; the host module defines ${SWARM_EXPORTS.join(", ")}`
          );
        }
        break;
      case "env":
        problems.push(
          `imports "env.${imported.name}", and the sandbox allows no module but "${WASI_MODULE}" and "${SWARM_MODULE}"; build with --use ${imported.name}=~lib/bee-wasm-js/assembly/runtime/${imported.name} (bee-wasm build does this for you)`
        );
        break;
      default:
        problems.push(
          `imports "${imported.module}.${imported.name}", and the sandbox allows no module but "${WASI_MODULE}" and "${SWARM_MODULE}"`
        );
    }
  }

  const entrypoint = options.entrypoint || WASI_ENTRYPOINT;
  const hasEntrypoint = exports.some(
    (e) => e.kind === "function" && e.name === entrypoint
  );
  if (!hasEntrypoint) {
    problems.push(
      options.entrypoint
        ? `does not export the entrypoint "${entrypoint}"`
        : `does not export "${WASI_ENTRYPOINT}"; a module is run as a WASI command unless the caller sets Swarm-Wasm-Entrypoint`
    );
  }

  if (!exports.some((e) => e.kind === "memory" && e.name === "memory")) {
    // Bee does not check this: checkImports rejects an *imported* memory and
    // nothing else. But the harness reads guest buffers through the export, and
    // a module with no memory answers INVALID to every call that moves bytes, so
    // it is worth failing the build over rather than shipping.
    problems.push(
      `does not export its memory as "memory"; the local harness reads guest buffers through that export, and a module with no memory gets INVALID from every host call that moves bytes (bee itself does not reject this, so it is a harness requirement rather than an ABI rule)`
    );
  }

  return problems;
}

/** Case-sensitive membership test over one of the export lists. */
function isSwarmExport(names: readonly string[], name: string): boolean {
  return names.includes(name);
}

/** Throws ModuleVerificationError unless the module links in the sandbox. */
export function verifyModule(
  wasm: Uint8Array | ArrayBuffer,
  options: VerifyOptions = {}
): void {
  const problems = checkModule(wasm, options);
  if (problems.length > 0) throw new ModuleVerificationError(problems);
}
