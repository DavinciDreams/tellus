type Point = { x: number; z: number };
type Surface = { level: number; floor: number };
type Sample = (x: number, z: number) => Surface | null;

// Search only on an explicit placement action. A moving boat should stop at
// shore rather than jump across an island to the next navigable point.
export function nearShore(origin: Point, water: boolean, radius: number, sample: Sample, draft = 0) {
  const clearance = Math.max(0.4, Math.min(12, radius));
  const fits = (x: number, z: number, level?: number) => {
    const s = sample(x, z);
    if (!s || !Number.isFinite(s.floor) || !Number.isFinite(s.level)) return null;
    if (!water) return s.floor >= s.level + 0.05 ? s : null;
    return s.level - s.floor >= 0.35 + Math.max(0, draft) &&
      (level === undefined || Math.abs(level - s.level) < 0.01) ? s : null;
  };
  const check = (x: number, z: number) => {
    const center = fits(x, z);
    if (!center) return null;
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      if (!fits(x + clearance * Math.cos(a), z + clearance * Math.sin(a), center.level)) return null;
    }
    return { x, z, y: water ? center.level + 0.14 : center.floor };
  };
  const here = check(origin.x, origin.z);
  if (here) return here;
  for (let d = 1; d <= 192; d += d < 12 ? 1 : d < 32 ? 2 : 8) {
    const n = Math.min(64, 8 + 4 * d);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      const point = check(origin.x + Math.cos(a) * d, origin.z + Math.sin(a) * d);
      if (point) return point;
    }
  }
  return null;
}

// Feet stay planted while wading. The same floor is used for walking,
// landing, idle correction and remote rendering to avoid a fall/settle loop.
export function wadingFloor(y: number, level: number | null, scale = 1) {
  return level === null ? y : Math.max(y, level - 0.92 * scale);
}
