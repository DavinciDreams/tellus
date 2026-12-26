const NEARBY_MOUNT_RADIUS = 32;

/** A rider's avatar and mount arrive independently. Keep visible mounts ahead of
 * scenery even when facing away, without opening the full load queue while moving. */
export function planWorldModelLoads(
  pending: ReadonlyMap<string, number>,
  lookup: (id: string) => { position: { x: number; z: number }; mount: boolean } | undefined,
  viewer: { x: number; z: number },
  yaw: number,
  selectedId: string | undefined,
  now: number,
  moving: boolean,
): string[] {
  const forwardX = Math.sin(yaw);
  const forwardZ = Math.cos(yaw);
  const candidates: { id: string; score: number }[] = [];
  for (const [id, queuedAt] of pending) {
    const item = lookup(id);
    if (!item) {
      // Let the pump discard stale ids, even in motion.
      candidates.push({ id, score: Infinity });
      continue;
    }
    const dx = item.position.x - viewer.x;
    const dz = item.position.z - viewer.z;
    const distance = Math.hypot(dx, dz);
    const selected = id === selectedId;
    const nearbyMount = item.mount && distance <= NEARBY_MOUNT_RADIUS;
    // Normal scenery gets a short grace period, never an indefinite pause.
    if (moving && !selected && !nearbyMount && now - queuedAt < 2_000) continue;
    const facing = distance > 0.001 ? (dx * forwardX + dz * forwardZ) / distance : 1;
    const score = selected ? -Infinity : nearbyMount ? distance - NEARBY_MOUNT_RADIUS - 1
      : distance + (facing < -0.2 ? 18 : 0) + (facing < 0.25 ? 8 : 0);
    candidates.push({ id, score });
  }
  return candidates.sort((a, b) => a.score - b.score).map(({ id }) => id);
}
