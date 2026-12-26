import { describe, expect, it } from "vitest";
import { planWorldModelLoads } from "./tellus-world-model-queue";
import { normalizeWorldThingAssetIdentity } from "./tellus-world-object-profile";

describe("replicated world models", () => {
  const models = new Map([
    ["tree", { position: { x: 0, z: 2 }, mount: false }],
    ["horse", { position: { x: 0, z: -20 }, mount: true }],
    ["distant", { position: { x: 0, z: 100 }, mount: true }],
    ["near", { position: { x: 0, z: -5 }, mount: false }],
  ]);
  const pending = new Map(Array.from(models.keys(), (id) => [id, 0] as const));
  const plan = (moving: boolean, now: number, selected?: string) =>
    planWorldModelLoads(pending, (id) => models.get(id), { x: 0, z: 0 }, 0, selected, now, moving);

  it("recovers the game asset when only the Hyades modelUrl is present", () => {
    const url = "/api/assets/model/horse-fixture/game-optimized";
    expect(normalizeWorldThingAssetIdentity(url)).toMatchObject({
      modelUrl: url, assetStoreModelId: "horse-fixture",
    });
  });

  it("admits a nearby mount during continuous movement without flushing scenery", () => {
    expect(plan(true, 120)).toEqual(["horse"]);
    expect(plan(true, 120, "distant")).toEqual(["distant", "horse"]);
  });

  it("resumes ordinary loads even without a pause in movement", () => {
    expect(plan(true, 2_000)).toEqual(["horse", "tree", "near", "distant"]);
  });

  it("respects selection, then nearby mounts, then ordinary distance and facing", () => {
    expect(plan(false, 120, "near")).toEqual(["near", "horse", "tree", "distant"]);
  });
});
