import { describe, expect, it, vi } from "vitest";
import { Vector3 } from "three";
import { throughDoor, wallSlotFree, safeLanding, exteriorThreshold, nearWall } from "./tellus-doorway";
import { doorwayViews } from "./tellus-doorway-views";

describe("walkable doors", () => {
  const flat = (x: number, z: number) => ({ x, y: 0, z });
  const origin = flat(0, 0);
  const bounds = { minX: -7, maxX: 7, minZ: -7, maxZ: 7 };
  it("keeps the authored interior arrival inside even when the given spawn is outside", () => {
    expect(safeLanding(0, -5.8, bounds, flat, () => true, [])).toEqual(flat(0, -5.8));
    expect(safeLanding(0, -10.3, bounds, flat, () => true, [])).toEqual(flat(0, -7));
  });
  it("steps clear of the actual threshold along its normal on either side of the world origin", () => {
    for (const x of [-3120, 3120]) {
      const p = safeLanding(x, 3000, null, flat, v => Math.abs(v.x - x) >= 2,
        [{ pos: flat(x, 3000), yaw: Math.PI / 2, radius: 2 }]);
      expect(p).toEqual(flat(x + 2.25, 3000));
    }
  });
  it("matches Three.js front and keeps a reachable strip before the collision wall", () => {
    for (const yaw of [0, 0.8, Math.PI / 2, Math.PI, -0.4]) {
      const { position } = exteriorThreshold(origin, yaw, 4, 12);
      const v = new Vector3(0, 0, 6.85).applyAxisAngle(new Vector3(0, 1, 0), yaw);
      expect(v.x).toBeCloseTo(position.x);
      expect(v.z).toBeCloseTo(position.z);
      expect(throughDoor(v.multiplyScalar(1.08), position, yaw, 1.35)).toBe(true);
    }
  });
  it("uses the wall facing the player when placing a new building portal", () => {
    expect(exteriorThreshold(origin, 0, 12, 6, flat(-10, 0)).position.x).toBeCloseTo(-6.85);
    expect(exteriorThreshold(origin, 0, 12, 6, flat(0, -10)).position.z).toBeCloseTo(-3.85);
  });
  it("ignores passersby and stacked floors even with an oversized radius", () => {
    expect(throughDoor(flat(1.3, 0), origin, 0, 12)).toBe(false);
    expect(throughDoor(flat(0, 1), origin, 0, 12)).toBe(false);
    expect(throughDoor({ ...origin, y: 3.1 }, origin, 0, 1.7)).toBe(false);
  });
  it("keeps adjacent destinations separate without blocking the upper floor", () => {
    expect(wallSlotFree(origin, [flat(2, 0)])).toBe(false);
    expect(wallSlotFree(origin, [flat(3, 0), { ...origin, y: 4 }])).toBe(true);
  });
  it("rejects distant walls but keeps a long wall on a diagonal approach", () => {
    const wall = { x: 10, z: 10, hx: 14, hz: 0.3 };
    expect(nearWall(0, 0, wall, 1)).toBe(true);
    expect(nearWall(100, 100, wall, 1)).toBe(false);
  });
  it("bounds local snapshots by world and forgets them when accounts change", () => {
    const drawImage = vi.fn();
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ drawImage }) }) });
    try {
      const a = doorwayViews("server", "alice");
      for (let i = 0; i < 25; i++) a.capture(String(i), { width: 1600, height: 900 } as HTMLCanvasElement);
      expect(drawImage).toHaveBeenCalledTimes(25);
      expect(a.get("0")).toBeUndefined();
      expect(a.get("24")?.width).toBe(192);
      expect(doorwayViews("server", "bob").get("24")).toBeUndefined();
      expect(a.get("24")).toBeUndefined();
    } finally { vi.unstubAllGlobals(); }
  });
});
