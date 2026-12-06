import { describe, expect, it } from "vitest";
import { agentViewCameraPose } from "./agent-view-camera";

describe("agentViewCameraPose", () => {
  it("faces the world origin at yaw zero and applies avatar eye height", () => {
    const pose = agentViewCameraPose({ x: 10, y: 2, z: 0 }, 2, 0, 0);
    expect(pose.eye).toEqual({ x: 10, y: 6.8, z: 0 });
    expect(pose.target.x).toBeCloseTo(-2);
    expect(pose.target.y).toBeCloseTo(6.8);
    expect(pose.target.z).toBeCloseTo(0);
  });

  it("rotates deterministically around the visitor and clamps pitch", () => {
    const left = agentViewCameraPose({ x: 10, y: 0, z: 0 }, 1, 90, 90);
    expect(left.target.x).toBeCloseTo(10);
    expect(left.target.z).toBeCloseTo(-10.3923, 3);
    expect(left.target.y).toBeCloseTo(8.4, 3);
  });

  it("faces a given focus point instead of the origin (chunked worlds: the map centre)", () => {
    // A chunked world's origin is a corner; an agent at (1300,1660) in a 2304-wide map looks at its middle.
    const pose = agentViewCameraPose({ x: 1300, y: 20, z: 1660 }, 1, 0, 0, { x: 1152, z: 1152 });
    const dx = pose.target.x - pose.eye.x;
    const dz = pose.target.z - pose.eye.z;
    expect(Math.hypot(dx, dz)).toBeCloseTo(12);
    expect(dx / dz).toBeCloseTo((1152 - 1300) / (1152 - 1660), 5);
    expect(dz).toBeLessThan(0);
    // Standing exactly on the focus keeps the stable +X fallback.
    const onFocus = agentViewCameraPose({ x: 1152, y: 0, z: 1152 }, 1, 0, 0, { x: 1152, z: 1152 });
    expect(onFocus.target.x).toBeCloseTo(1164);
    expect(onFocus.target.z).toBeCloseTo(1152);
  });

  it("uses a stable +X heading at the world origin", () => {
    const pose = agentViewCameraPose({ x: 0, y: 0, z: 0 }, Number.NaN, 0, 0);
    expect(pose.eye.y).toBeCloseTo(2.4);
    expect(pose.target.x).toBeCloseTo(12);
    expect(pose.target.z).toBeCloseTo(0);
  });
});
