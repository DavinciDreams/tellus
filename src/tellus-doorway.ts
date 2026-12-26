import type { Vec3 } from "./tellus-types";

// A spawn is a destination coordinate, not a direction from the world origin.
// Move an arrival away from a door only after resolving that door in its own world.
export function safeLanding(
  x: number, z: number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null,
  ground: (x: number, z: number) => Vec3,
  clear: (p: Vec3) => boolean,
  doors: { pos: Vec3; yaw: number; radius: number }[],
): Vec3 {
  const project = (x: number, z: number) => bounds
    ? ground(Math.max(bounds.minX, Math.min(x, bounds.maxX)), Math.max(bounds.minZ, Math.min(z, bounds.maxZ)))
    : ground(x, z);
  const requested = project(x, z);
  if (clear(requested)) return requested;
  for (const { pos, yaw, radius } of doors) {
    if (Math.hypot(requested.x - pos.x, requested.z - pos.z) > radius) continue;
    for (const distance of [radius + 0.25, radius + 1.25]) {
      const p = project(pos.x + Math.sin(yaw) * distance, pos.z + Math.cos(yaw) * distance);
      if (clear(p)) return p;
    }
  }
  for (let i = 0; i < 24; i++) {
    const distance = 2.6 + Math.floor(i / 8) * 1.8;
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const p = project(requested.x + Math.cos(angle) * distance, requested.z + Math.sin(angle) * distance);
    if (clear(p)) return p;
  }
  return bounds ? project((bounds.minX + bounds.maxX) / 2, (bounds.minZ + bounds.maxZ) / 2) : requested;
}

// The broad phase must enclose the rotated rectangle even at its corners.
export function nearWall(x: number, z: number, wall: { x: number; z: number; hx: number; hz: number }, reach: number) {
  const margin = wall.hx + wall.hz + reach;
  return Math.abs(wall.x - x) <= margin && Math.abs(wall.z - z) <= margin;
}

export function wallSlotFree(point: Vec3, occupied: Vec3[]) {
  return occupied.every(p => Math.abs(p.y - point.y) >= 3.15 || Math.hypot(point.x - p.x, point.z - p.z) >= 2.75);
}

export function throughDoor(point: Vec3, position: Vec3, rotationY: number, radius: number) {
  const dx = point.x - position.x;
  const dz = point.z - position.z;
  const sin = Math.sin(rotationY);
  const cos = Math.cos(rotationY);
  const depth = dx * sin + dz * cos;
  const lateral = dx * cos - dz * sin;
  const scale = Math.min(2.4, Math.max(0.55, radius / 1.7));
  return Math.abs(lateral) <= Math.min(1.15, 0.99 * scale) &&
    depth >= -0.42 && depth <= 0.72 &&
    point.y >= position.y - 0.35 && point.y <= position.y + 2.95 * scale;
}

// Face the closest wall to the player, in the model's Three.js coordinate system.
// Clearance includes the largest wall half-thickness and the player's margin.
export function exteriorThreshold(center: Vec3, yaw: number, width: number, depth: number, player?: Vec3) {
  let rotationY = yaw;
  let distance = depth / 2;
  if (player) {
    const dx = player.x - center.x;
    const dz = player.z - center.z;
    const x = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
    const z = Math.sin(yaw) * dx + Math.cos(yaw) * dz;
    if (Math.abs(x) * depth > Math.abs(z) * width) {
      rotationY += Math.sign(x) * Math.PI / 2;
      distance = width / 2;
    } else if (z < 0) rotationY += Math.PI;
  }
  distance = Math.max(distance, 1.4) + 0.85;
  return { rotationY, position: {
    x: center.x + Math.sin(rotationY) * distance,
    y: center.y,
    z: center.z + Math.cos(rotationY) * distance,
  } };
}
