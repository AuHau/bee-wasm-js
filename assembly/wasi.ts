// The slice of wasi_snapshot_preview1 this library uses. Bee wires stdin to the
// request body and stdout to the response, and exposes request metadata through
// the environment (REQUEST_METHOD), so those are the syscalls that matter.
//
// Declaring them here rather than depending on a WASI shim keeps the emitted
// import list exactly `wasi_snapshot_preview1` + `swarm`, which is what the
// sandbox's import check demands.

export const FD_STDIN: u32 = 0;
export const FD_STDOUT: u32 = 1;
export const FD_STDERR: u32 = 2;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_read")
export declare function fd_read(fd: u32, iovs: usize, iovsLen: u32, nread: usize): u32;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "fd_write")
export declare function fd_write(fd: u32, iovs: usize, iovsLen: u32, nwritten: usize): u32;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "proc_exit")
export declare function proc_exit(code: u32): void;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "environ_sizes_get")
export declare function environ_sizes_get(countPtr: usize, bufSizePtr: usize): u32;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "environ_get")
export declare function environ_get(environPtr: usize, environBufPtr: usize): u32;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "random_get")
export declare function random_get(bufPtr: usize, bufLen: u32): u32;

// @ts-ignore: decorator
@external("wasi_snapshot_preview1", "clock_time_get")
export declare function clock_time_get(clockId: u32, precision: u64, timePtr: usize): u32;
