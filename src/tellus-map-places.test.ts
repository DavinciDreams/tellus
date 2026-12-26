import { describe, expect, it } from "vitest";
import { bearing, relativeBearingDegrees, groupSpots, mapCenter, nearestFirst, portalPoint, mapPlaces } from "./tellus-map-places";
import type { GeneratedThing } from "./tellus-types";
import type { WorldPortal } from "./world-protocol";

const position = { x: 3074, y: 0, z: 3074 };
const item = (id: string, name: string): GeneratedThing => ({
  id, prompt: name, kind: "object", position, rotationY: 0,
  creatorId: "visitor", scale: 1, color: 0, verticalOffset: 0,
});
const door: WorldPortal = {
  id: "gate", label: "Grand Hall", worldId: "main", position: { x: 3110, y: 0, z: 2910 },
  radius: 2, target: { kind: "interior", worldId: "interior-hall" },
};

describe("world map places", () => {
  it("keeps six coincident items individually addressable, including repeated names", () => {
    const items = Array.from({ length: 6 }, (_, i) => item(String(i), "Crystal"));
    const guide = mapPlaces(items, [door], String);
    const groups = groupSpots(guide);
    expect(groups.map(group => group.length)).toEqual([1, 6]);
    expect(new Set(groups[1].map(p => p.key)).size).toBe(6);
    expect(nearestFirst(position, [...guide].reverse())[0].name).toBe("Grand Hall");
  });
  it("moves an attached door with its rotated anchor and keeps the fallback without one", () => {
    const offset = { x: 4, y: 1, z: 0 };
    const attached = { ...door, anchorThingId: "house", anchorOffset: offset, label: "" };
    const anchor = { ...item("house", "Cottage"), rotationY: Math.PI / 2 };
    const [entry] = mapPlaces([anchor], [attached], () => "Studio");
    expect(entry.name).toBe("Studio");
    expect(entry.position).toEqual({x: 3074, y: 1, z: 3078});
    expect(portalPoint(attached)).toEqual(door.position);
    expect(portalPoint(door, anchor)).toEqual(door.position);
  });
  it("uses north as decreasing Z and east as increasing X", () => {
    const origin = { x: 0, z: 0 };
    expect(bearing(origin, origin)).toBe("Here");
    expect(bearing(origin, { x: 3, z: -4 })).toBe("5 m NE");
    expect(bearing(origin, { x: -3, z: 4 })).toBe("5 m SW");
    expect(bearing(origin, { x: 0, z: -10 })).toBe("10 m N");
  });
  it("uses the resolved interior exit without transforming it twice", () => {
    const resolved = { x: 2, y: 0, z: -8 };
    const attached = { ...door, mapPosition: resolved, anchorThingId: "house", anchorOffset: position };
    expect(mapPlaces([item("house", "Cottage")], [attached], String)[0].position).toEqual(resolved);
  });
  it("turns the tracking arrow clockwise to the right, even across the yaw wrap", () => {
    expect(relativeBearingDegrees(1, 0, Math.PI)).toBeCloseTo(90);
    expect(relativeBearingDegrees(-1, 0, Math.PI)).toBeCloseTo(-90);
    expect(relativeBearingDegrees(1, 0, 0)).toBeCloseTo(-90);
    expect(relativeBearingDegrees(0, -1, -Math.PI)).toBeCloseTo(0);
  });
  it("keeps one raster origin until a cell boundary is crossed", () => {
    expect(mapCenter({x: 3072, z: 3072})).toEqual(mapCenter({x: 3081, z: 3077}));
    expect(mapCenter({x: 3100, z: 3072})).toEqual({x: 3120, z: 3072});
  });
});
