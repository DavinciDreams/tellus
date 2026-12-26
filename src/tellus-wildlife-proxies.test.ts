import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { WildlifePresentationPose } from "./tellus-wildlife-interpolation";
import type { WildlifeLodAssignment } from "./tellus-wildlife-lod";
import { createWildlifeProxyGeometry, WildlifeProxyRenderer } from "./tellus-wildlife-proxies";

describe("wildlife proxy geometry", () => {
  it("keeps a recognizable stag silhouette inside the single-draw proxy budget", () => {
    const geometry = createWildlifeProxyGeometry();
    const triangles = (geometry.index?.count ?? geometry.getAttribute("position").count) / 3;
    expect(triangles).toBe(388);
    expect(triangles).toBeLessThanOrEqual(400);
    expect(geometry.boundingBox?.max.y).toBeGreaterThan(2.4);
    expect(geometry.boundingBox?.max.z).toBeGreaterThan(1.2);
    geometry.dispose();
  });
});

const deer: WildlifeLodAssignment = {
  id: "stag",
  tier: "impostor",
  distanceMeters: 42,
  visible: true,
  supportsInstancedAnimation: false,
  updateIntervalFrames: 12,
};

function fixture() {
  const scene = new THREE.Scene();
  const renderer = new WildlifeProxyRenderer(scene);
  const pose: WildlifePresentationPose = {
    id: deer.id,
    position: { x: 0, y: 0, z: -42 },
    rotationY: 0,
    state: "wander",
    animationIntent: "walk",
    speedMetersPerSecond: 1,
    revision: 1,
    sampleAgeMs: 0,
    extrapolated: false,
  };
  const poses = new Map([[deer.id, pose]]);
  return { scene, renderer, pose, poses };
}

describe("WildlifeProxyRenderer", () => {
  it("allocates only for actual proxy poses and releases instanced buffers on disposal", () => {
    const { scene, renderer, poses } = fixture();
    renderer.sync([], poses);
    renderer.sync([{ ...deer, tier: "full" }], poses);
    renderer.sync([deer], new Map());
    expect(scene.children).toHaveLength(0);
    renderer.sync([deer], poses);
    const mesh = scene.children[0] as THREE.InstancedMesh;
    let disposed = false;
    mesh.addEventListener("dispose", () => { disposed = true; });
    renderer.dispose();
    expect(disposed).toBe(true);
    expect(scene.children).toHaveLength(0);
  });

  it("queues only changed attributes and bounds pending updates while offscreen", () => {
    const { scene, renderer, pose, poses } = fixture();
    renderer.sync([deer], poses);
    const mesh = scene.children[0] as THREE.InstancedMesh;
    const matrix = mesh.instanceMatrix;
    const color = mesh.instanceColor!;
    const initial = [matrix.version, color.version];
    renderer.sync([deer], poses);
    expect([matrix.version, color.version]).toEqual(initial);
    pose.state = "flee";
    renderer.sync([deer], poses);
    expect([matrix.version, color.version]).toEqual([initial[0], initial[1] + 1]);
    pose.position.x++;
    renderer.sync([deer], poses);
    renderer.sync([{ ...deer, tier: "instanced" }], poses);
    expect([matrix.version, color.version]).toEqual([initial[0] + 2, initial[1] + 1]);
    expect(matrix.updateRanges).toEqual([{ start: 0, count: 16 }]);
    expect(color.updateRanges).toEqual([{ start: 0, count: 3 }]);
    renderer.dispose();
  });

  it("rechecks frustum bounds when deer enter view or the herd disappears and returns", () => {
    const { scene, renderer, pose, poses } = fixture();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
    pose.position.x = 120;
    renderer.sync([deer], poses);
    const mesh = scene.children[0] as THREE.InstancedMesh;
    expect(frustum.intersectsObject(mesh)).toBe(false);
    pose.position.x = 0;
    renderer.sync([deer], poses);
    expect(frustum.intersectsObject(mesh)).toBe(true);
    renderer.sync([], poses);
    expect(mesh.visible).toBe(false);
    expect(mesh.boundingSphere).toBeNull();
    renderer.sync([deer], poses);
    expect(mesh.visible).toBe(true);
    expect(frustum.intersectsObject(mesh)).toBe(true);
    renderer.dispose();
  });
});
