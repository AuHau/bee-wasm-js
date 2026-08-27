// Allocates, which is enough to pull in AssemblyScript's abort import.
export function _start(): void {
  const data = new Uint8Array(4);
  assert(data.length == 4, "unexpected length");
}
