import { describe, expect, it } from "vitest";
import { degrees, fitHull, hullTarget, radians, resizedBounds } from "./tellus-asset-sizing";
import type { GeneratedThing } from "./tellus-types";

const ship: GeneratedThing = {
  id: "vessel", kind: "object", creatorId: "visitor", position: { x: 0, y: 0, z: 0 },
  scale: 1, rotationY: 0, prompt: "Sailing ship", color: 0, verticalOffset: 0,
};
describe("Tellus catalog fitting", () => {
  it("grows a short hull and shrinks an oversized hull while keeping its proportions", () => {
    for (const depth of [3.5, 28]) {
      const size = { width: 1, height: 7, depth };
      const scale = fitHull(ship, size, hullTarget(ship)!);
      const changed = resizedBounds(ship, size, scale);
      expect(changed.depth).toBeCloseTo(14);
      expect(changed.height / changed.width).toBeCloseTo(7);
    }
    expect(ship.scale).toBe(1);
  });
  it("recognizes small craft and excludes animals, decorative models and aircraft", () => {
    expect(hullTarget({ ...ship, prompt: "Kayak" })).toBe(4);
    expect(hullTarget({ ...ship, prompt: "Galleon" })).toBe(14);
    for (const prompt of ["Airship", "Whale", "Ship in a bottle", "Toy sailboat", "Friendship"]) {
      expect(hullTarget({ ...ship, prompt })).toBeNull();
    }
  });
  it("honors limits and converts exact quarter turns", () => {
    expect(fitHull(ship, { width: 0.01, height: 7, depth: 0.01 }, 14)).toBe(12);
    expect(degrees(radians(-90))).toBe(-90);
  });
});
