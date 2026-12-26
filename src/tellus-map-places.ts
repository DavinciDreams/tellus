import type { GeneratedThing, Vec3 } from "./tellus-types";
import type { WorldPortal } from "./world-protocol";

export type Point = Pick<Vec3, "x" | "z">;

// Increasing yaw turns left from +Z, while CSS rotates clockwise.
export function relativeBearingDegrees(dx: number, dz: number, yaw: number): number {
  const r = yaw - Math.atan2(dx, dz);
  return Math.atan2(Math.sin(r), Math.cos(r)) * 180 / Math.PI;
}

export function bearing(from: Point, to: Point): string {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.5) return "Here";
  const octant = (Math.round(Math.atan2(dx, -dz) * 4 / Math.PI) + 8) % 8;
  return `${Math.round(d)} m ${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][octant]}`;
}

// Terrain is rasterized once per cell. Use its exact center for markers and clicks too.
export function mapCenter(point: Point, cell = 48): Point {
  return { x: Math.round(point.x / cell) * cell, z: Math.round(point.z / cell) * cell };
}

export function portalPoint(
  portal: Pick<WorldPortal, "position" | "anchorOffset">,
  anchor?: Pick<GeneratedThing, "position" | "rotationY">,
): Vec3 {
  const offset = portal.anchorOffset;
  if (!anchor || !offset) return portal.position;
  const cos = Math.cos(anchor.rotationY ?? 0);
  const sin = Math.sin(anchor.rotationY ?? 0);
  return {
    x: anchor.position.x + offset.x * cos - offset.z * sin,
    y: anchor.position.y + offset.y,
    z: anchor.position.z + offset.x * sin + offset.z * cos,
  };
}

export function spot(position: Point): string {
  return `${position.x},${position.z}`;
}

export function groupSpots<T extends { position: Point }>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = spot(item.position);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return Array.from(groups.values());
}

export interface MapPlace {
  key: string;
  name: string;
  position: Vec3;
  item?: GeneratedThing;
}

export function mapPlaces(
  items: GeneratedThing[],
  doors: (WorldPortal & { mapPosition?: Vec3 })[],
  fallback: (target: string) => string,
): MapPlace[] {
  const byId = new Map(items.map(item => [item.id, item]));
  return [
    ...doors.map(door => ({
      key: "portal/" + door.id,
      name: door.label?.trim() || fallback(door.target.worldId),
      position: door.mapPosition ?? portalPoint(door, door.anchorThingId ? byId.get(door.anchorThingId) : undefined),
    })),
    ...items.map(item => ({
      key: "item/" + item.id, name: item.prompt?.trim() || item.kind, position: item.position, item,
    })),
  ];
}

export function nearestFirst(origin: Point | undefined, places: MapPlace[]) {
  if (!origin) return places;
  const distance = (p: MapPlace) => Math.hypot(p.position.x - origin.x, p.position.z - origin.z);
  return [...places].sort((a, b) => Number(!!a.item) - Number(!!b.item) || distance(a) - distance(b));
}
