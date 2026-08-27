/**
 * Shared vocabulary between the guest ABI, the local harness and the node.
 *
 * The values here mirror bee: `pkg/compute/compute.go` (Status),
 * `pkg/compute/host.go` (result codes, the swarm export set) and
 * `pkg/compute/limits.go` (the default budgets). They are the contract, so keep
 * them in step with those files.
 */

/** Length of a Swarm address, reference or postage batch id, in bytes. */
export const ADDRESS_LENGTH = 32;

/** Largest payload `swarm_chunk_put` accepts: 8-byte span + up to 4096 bytes. */
export const MAX_CHUNK_LENGTH = 4104;

/** The host module a guest reaches the node through. */
export const SWARM_MODULE = "swarm";

/** The only other module a guest may import from. */
export const WASI_MODULE = "wasi_snapshot_preview1";

/** Entrypoint of a WASI command module. */
export const WASI_ENTRYPOINT = "_start";

/** Exactly the functions the swarm host module defines. */
export const SWARM_EXPORTS = [
  "swarm_bytes_get",
  "swarm_bytes_put",
  "swarm_chunk_get",
  "swarm_chunk_put",
  "swarm_execute",
] as const;

/** Result code every swarm host function returns. */
export const Code = {
  OK: 0,
  NOT_FOUND: 1,
  DENIED: 2,
  BUDGET_EXHAUSTED: 3,
  BUFFER_TOO_SMALL: 4,
  INVALID: 5,
  EXEC_FAILED: 6,
} as const;

export type Code = (typeof Code)[keyof typeof Code];

/** Name of a result code, for messages. */
export function codeName(code: number): string {
  const found = Object.entries(Code).find(([, value]) => value === code);
  return found ? found[0] : `UNKNOWN(${code})`;
}

/**
 * Verdict on an execution.
 *
 * `ok`, `out-of-fuel`, `trap` and `invalid-module` are verdicts on the program.
 * `host-error` is a failure local to the node and is never a statement about the
 * module.
 */
export type Status = "ok" | "out-of-fuel" | "trap" | "invalid-module" | "host-error";

/** Budgets bounding one execution tree. Zero or absent means the default. */
export interface Limits {
  /** Deterministic gas budget. Carried by bee but not enforced by its engine. */
  fuel?: number;
  /** Maximum linear memory, in bytes. */
  memory?: number;
  /** Exported function to invoke instead of `_start`. */
  entrypoint?: string;
  /** Host calls one execution tree may make. Default 64. */
  hostCalls?: number;
  /** Bytes the host calls of one tree may move, both directions. Default 32 MiB. */
  hostBytes?: number;
  /** Execution levels a swarm_execute tree may reach, outermost included. Default 4. */
  depth?: number;
}

/** Defaults bee applies when a limit is left unset (pkg/compute/limits.go). */
export const DEFAULT_HOST_CALLS = 64;
export const DEFAULT_HOST_BYTES = 32 * 1024 * 1024;
export const DEFAULT_DEPTH = 4;

/** Result of an execution, local or remote. */
export interface ExecutionResult {
  status: Status;
  output: Uint8Array;
  /** Always 0 today: bee's phase-0 engine does not meter fuel. */
  fuelConsumed: number;
  trapMessage?: string;
}

/** Hex encoding of an address, without a 0x prefix. */
export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/** Decodes a hex address, with or without a 0x prefix. */
export function fromHex(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error(`not a hex string: ${hex}`);
  }
  return new Uint8Array(Buffer.from(clean, "hex"));
}
