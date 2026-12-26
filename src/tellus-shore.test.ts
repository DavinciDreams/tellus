import { describe, expect, it } from "vitest";
import { nearShore, wadingFloor } from "./tellus-shore";

describe("chunked shoreline", () => {
  const start = { x: 3072, z: 3171 };
  const beach = (x: number) => ({ level: 2, floor: 2 - (x - start.x) * 0.5 });
  it("searches from the object, clears the footprint, and accounts for submerged offsets", () => {
    expect(nearShore(start, true, 2, beach)).toEqual({ x: 3075, y: 2.14, z: 3171 });
    expect(nearShore(start, true, 2, beach, 1)?.x).toBe(3077);
    expect(nearShore(start, false, 2, beach)?.x).toBeLessThan(3070);
  });
  it("stays put when already clear, avoids height discontinuities and unknown tiles", () => {
    const origin = { ...start, x: 3088 };
    expect(nearShore(origin, true, 1, beach)).toMatchObject(origin);
    expect(nearShore(start, true, 1, () => null)).toBeNull();
    expect(nearShore(start, true, 1, () => ({ level: 0, floor: -0.1 }))).toBeNull();
    expect(nearShore(start, true, 1, x => ({ level: x, floor: -100 }))).toBeNull();
  });
  it("keeps waders, swimmers, tall avatars, and dry worlds on the correct floor", () => {
    expect(wadingFloor(-0.4, 0)).toBe(-0.4);
    expect(wadingFloor(-3, 0)).toBe(-0.92);
    expect(wadingFloor(-3, 0, 2)).toBe(-1.84);
    expect(wadingFloor(-3, null)).toBe(-3);
  });
});
