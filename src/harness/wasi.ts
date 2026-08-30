/**
 * The slice of wasi_snapshot_preview1 the harness implements.
 *
 * Bee provides all of preview1 through wazero; this covers what a module built
 * with this SDK actually calls, plus the handful of syscalls a Rust or TinyGo
 * runtime touches on startup. A module importing something outside this set is
 * reported by name rather than failing to link, because that is a gap in the
 * harness and not a verdict on the module.
 */

import { randomFillSync } from "node:crypto";

/** preview1 errno values used here. */
const ESUCCESS = 0;
const EBADF = 8;
const EINVAL = 28;
const ENOSYS = 52;

const FD_STDIN = 0;
const FD_STDOUT = 1;
const FD_STDERR = 2;

/** Thrown by proc_exit to unwind the guest. */
export class ExitError extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`module exited with code ${code}`);
    this.name = "ExitError";
    this.code = code;
  }
}

/** Thrown when the guest calls a syscall the harness does not implement. */
export class UnsupportedSyscallError extends Error {
  constructor(name: string) {
    super(
      `the local harness does not implement wasi_snapshot_preview1.${name}; bee provides all of preview1, so this module may still run on a node`
    );
    this.name = "UnsupportedSyscallError";
  }
}

export interface WasiOptions {
  /** Request body, handed to the guest on stdin. */
  input: Uint8Array;
  /**
   * Environment the guest sees, in order. Bee never inherits the host
   * environment.
   *
   * Ordered pairs rather than an object because the guest can observe the order
   * through `environ_get`, and bee fixes it deliberately (`Request.Env` is a
   * slice for the same reason).
   */
  env: ReadonlyArray<readonly [string, string]>;
  /** Resolves the guest's memory, which may grow between calls. */
  memory: () => WebAssembly.Memory;
  onStdout: (chunk: Uint8Array) => void;
  onStderr: (chunk: Uint8Array) => void;
}

/** Names this module implements, in the order preview1 lists them. */
export const HARNESS_WASI_FUNCTIONS = [
  "args_get",
  "args_sizes_get",
  "clock_time_get",
  "environ_get",
  "environ_sizes_get",
  "fd_close",
  "fd_fdstat_get",
  "fd_prestat_get",
  "fd_prestat_dir_name",
  "fd_read",
  "fd_seek",
  "fd_write",
  "poll_oneoff",
  "proc_exit",
  "random_get",
  "sched_yield",
] as const;

/** Builds the wasi_snapshot_preview1 import object. */
export function createWasi(options: WasiOptions): WebAssembly.ModuleImports {
  const view = () => new DataView(options.memory().buffer);
  const bytes = () => new Uint8Array(options.memory().buffer);
  let stdinPos = 0;

  const environ = options.env.map(([key, value]) => Buffer.from(`${key}=${value}\0`, "utf8"));

  /** Reads an iovec array as [pointer, length] pairs. */
  const readIovs = (iovs: number, iovsLen: number): Array<[number, number]> => {
    const data = view();
    const out: Array<[number, number]> = [];
    for (let i = 0; i < iovsLen; i++) {
      const base = iovs + i * 8;
      out.push([data.getUint32(base, true), data.getUint32(base + 4, true)]);
    }
    return out;
  };

  return {
    args_get: () => ESUCCESS,

    args_sizes_get: (countPtr: number, sizePtr: number) => {
      const data = view();
      data.setUint32(countPtr, 0, true);
      data.setUint32(sizePtr, 0, true);
      return ESUCCESS;
    },

    clock_time_get: (clockId: number, _precision: bigint, timePtr: number) => {
      const now =
        clockId === 1 ? process.hrtime.bigint() : BigInt(Date.now()) * 1_000_000n;
      view().setBigUint64(timePtr, now, true);
      return ESUCCESS;
    },

    environ_get: (environPtr: number, bufPtr: number) => {
      const data = view();
      const memory = bytes();
      let cursor = bufPtr;
      environ.forEach((entry, i) => {
        data.setUint32(environPtr + i * 4, cursor, true);
        memory.set(entry, cursor);
        cursor += entry.length;
      });
      return ESUCCESS;
    },

    environ_sizes_get: (countPtr: number, sizePtr: number) => {
      const data = view();
      data.setUint32(countPtr, environ.length, true);
      data.setUint32(
        sizePtr,
        environ.reduce((total, entry) => total + entry.length, 0),
        true
      );
      return ESUCCESS;
    },

    fd_close: () => ESUCCESS,

    fd_fdstat_get: (fd: number, statPtr: number) => {
      if (fd > FD_STDERR) return EBADF;
      const data = view();
      // A character device with no rights to speak of, which is what stdio is.
      data.setUint8(statPtr, 2);
      data.setUint16(statPtr + 2, 0, true);
      data.setBigUint64(statPtr + 8, 0n, true);
      data.setBigUint64(statPtr + 16, 0n, true);
      return ESUCCESS;
    },

    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,

    fd_read: (fd: number, iovs: number, iovsLen: number, nreadPtr: number) => {
      if (fd !== FD_STDIN) return EBADF;
      const memory = bytes();
      let read = 0;
      for (const [ptr, len] of readIovs(iovs, iovsLen)) {
        if (stdinPos >= options.input.length) break;
        const slice = options.input.subarray(stdinPos, stdinPos + len);
        memory.set(slice, ptr);
        stdinPos += slice.length;
        read += slice.length;
        if (slice.length < len) break;
      }
      view().setUint32(nreadPtr, read, true);
      return ESUCCESS;
    },

    fd_seek: () => EINVAL,

    fd_write: (fd: number, iovs: number, iovsLen: number, nwrittenPtr: number) => {
      if (fd !== FD_STDOUT && fd !== FD_STDERR) return EBADF;
      const memory = bytes();
      let written = 0;
      for (const [ptr, len] of readIovs(iovs, iovsLen)) {
        // Copy: the guest may reuse the buffer as soon as this returns.
        const chunk = memory.slice(ptr, ptr + len);
        if (fd === FD_STDOUT) options.onStdout(chunk);
        else options.onStderr(chunk);
        written += len;
      }
      view().setUint32(nwrittenPtr, written, true);
      return ESUCCESS;
    },

    poll_oneoff: () => ENOSYS,

    proc_exit: (code: number) => {
      throw new ExitError(code);
    },

    random_get: (ptr: number, len: number) => {
      randomFillSync(bytes(), ptr, len);
      return ESUCCESS;
    },

    sched_yield: () => ESUCCESS,
  };
}
