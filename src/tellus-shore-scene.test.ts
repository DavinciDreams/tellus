import { expect, it } from "vitest";
import { swimmer, swimPose } from "./tellus-shore-scene";

it("keeps pets, props and land animals out of the swimming loop", () => {
  expect(swimmer({ kind: "animal", prompt: "wild dolphin" })).toBe(true);
  expect(swimmer({ kind: "animal", prompt: "fish", petOwnerId: "me" })).toBe(false);
  expect(swimmer({ kind: "animal", prompt: "horse" })).toBe(false);
});

it("stays underwater on a bounded path and rejects unloaded or shallow samples", () => {
  for (let i = 0; i < 100; i++) {
    const p = swimPose(40, 60, i, () => ({ level: 2, floor: 1 }))!;
    expect(Math.hypot(p.x - 40, p.z - 60)).toBeLessThan(1.4);
    expect(p.y).toBeLessThan(2);
    expect(p.y).toBeGreaterThan(1);
  }
  expect(swimPose(0, 0, 1, () => null)).toBeUndefined();
  expect(swimPose(0, 0, 1, () => ({ level: 2, floor: 2 }))).toBeUndefined();
});
