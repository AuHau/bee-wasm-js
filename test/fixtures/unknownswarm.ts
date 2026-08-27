// Imports a function the swarm host module does not define.
// @ts-ignore: decorator
@external("swarm", "swarm_teleport")
declare function swarmTeleport(ptr: usize): u32;

export function _start(): void {
  swarmTeleport(0);
}
