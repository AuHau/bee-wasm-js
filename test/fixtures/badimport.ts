// Imports a module the sandbox does not provide.
// @ts-ignore: decorator
@external("custom", "do_something")
declare function doSomething(): void;

export function _start(): void {
  doSomething();
}
