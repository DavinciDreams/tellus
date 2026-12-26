import type { GeneratedThing } from "./tellus-types";
import { worldThingTargetHeight, worldThingVehicleMode } from "./tellus-world-object-profile";

export type Size = { width: number; height: number; depth: number };
export type Pose = { scale: number; rotationX: number; rotationY: number; rotationZ: number };

export function resizedBounds(thing: GeneratedThing, measured: Size, scale: number): Size {
  const ratio = worldThingTargetHeight({ ...thing, scale }) / worldThingTargetHeight(thing);
  return { width: measured.width * ratio, height: measured.height * ratio, depth: measured.depth * ratio };
}

// Fit the horizontal hull, not the mast. Do not turn dolphins, toys or airships into boats.
export function hullTarget(thing: GeneratedThing): number | null {
  const name = thing.prompt.toLowerCase().replace(/[_-]/g, " ");
  if (worldThingVehicleMode(thing) !== "water" || /\b(toy|model|miniature|bottle)\b/.test(name)) return null;
  if (/\b(canoe|kayak|skiff|dinghy|raft|rowboat)\b/.test(name)) return 4;
  if (/\b(ship|sailboat|galleon|schooner|yacht|ferry|trawler|longship|battleship|frigate|vessel)\b/.test(name)) return 14;
  if (/\b(boat|speedboat|motorboat)\b/.test(name)) return 8;
  return null;
}

export function fitHull(thing: GeneratedThing, size: Size, length: number): number {
  const span = Math.max(size.width, size.depth);
  if (!Number.isFinite(span) || span <= 0) return thing.scale;
  // Model fitting clamps heights by category, so a raw ratio can give a wrong answer.
  let lo = 0.25, hi = 12;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const bounds = resizedBounds(thing, size, mid);
    if (Math.max(bounds.width, bounds.depth) < length) lo = mid;
    else hi = mid;
  }
  return Math.round(hi * 1000) / 1000;
}

export const degrees = (radians: number) => Math.round(radians * 1800 / Math.PI) / 10;
export const radians = (deg: number) => deg * Math.PI / 180;
