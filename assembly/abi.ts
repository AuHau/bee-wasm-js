// Raw declarations of the `swarm` host module, mirroring the guest ABI
// documented in bee's pkg/compute/README.md.
//
// Every function returns a result code rather than trapping, so a module can
// react to a refusal instead of dying. Addresses, references and batch ids are
// always 32 bytes and therefore carry no length argument.

/** Length of a Swarm address, reference or postage batch id, in bytes. */
export const ADDRESS_LENGTH: i32 = 32;

/**
 * Largest payload `swarm_chunk_put` accepts: an 8-byte span followed by up to
 * 4096 bytes of data.
 */
export const MAX_CHUNK_LENGTH: i32 = 4104;

/** Result code returned by every `swarm` host function. */
export enum Code {
  /** The call succeeded. */
  OK = 0,
  /** Nothing is stored at that address. */
  NOT_FOUND = 1,
  /** The node refused: an unusable batch, or a second batch in one execution. */
  DENIED = 2,
  /** The call, byte or depth budget is spent. */
  BUDGET_EXHAUSTED = 3,
  /** The payload does not fit the buffer; the required length is at outLenPtr. */
  BUFFER_TOO_SMALL = 4,
  /** A pointer is out of bounds, or the arguments are malformed. */
  INVALID = 5,
  /** `swarm_execute` ran the nested module and it trapped or was invalid. */
  EXEC_FAILED = 6,
}

/** Human readable name of a result code, for abort messages and logs. */
export function codeName(code: Code): string {
  switch (code) {
    case Code.OK: return "OK";
    case Code.NOT_FOUND: return "NOT_FOUND";
    case Code.DENIED: return "DENIED";
    case Code.BUDGET_EXHAUSTED: return "BUDGET_EXHAUSTED";
    case Code.BUFFER_TOO_SMALL: return "BUFFER_TOO_SMALL";
    case Code.INVALID: return "INVALID";
    case Code.EXEC_FAILED: return "EXEC_FAILED";
    default: return "UNKNOWN";
  }
}

// @ts-ignore: decorator
@external("swarm", "swarm_bytes_get")
export declare function swarm_bytes_get(
  addrPtr: usize,
  bufPtr: usize,
  bufLen: u32,
  outLenPtr: usize
): u32;

// @ts-ignore: decorator
@external("swarm", "swarm_bytes_put")
export declare function swarm_bytes_put(
  batchPtr: usize,
  dataPtr: usize,
  dataLen: u32,
  outAddrPtr: usize
): u32;

// @ts-ignore: decorator
@external("swarm", "swarm_chunk_get")
export declare function swarm_chunk_get(
  addrPtr: usize,
  bufPtr: usize,
  bufLen: u32,
  outLenPtr: usize
): u32;

// @ts-ignore: decorator
@external("swarm", "swarm_chunk_put")
export declare function swarm_chunk_put(
  batchPtr: usize,
  dataPtr: usize,
  dataLen: u32,
  outAddrPtr: usize
): u32;

// @ts-ignore: decorator
@external("swarm", "swarm_execute")
export declare function swarm_execute(
  addrPtr: usize,
  inputPtr: usize,
  inputLen: u32,
  bufPtr: usize,
  bufLen: u32,
  outLenPtr: usize
): u32;
