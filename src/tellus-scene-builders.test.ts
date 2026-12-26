import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { GeneratedThing } from "./tellus-types";
import {
  createGeneratedMesh,
  fitModelToHeight,
  fittedModelDimensions,
  generatedGltfCache,
  generatedModelHasRuntimeAnimations,
  inferGeneratedKind,
  loadGeneratedGltfObject,
  placeObjectAboveGround,
} from "./tellus-scene-builders";

describe("Tellus generated scene helpers", () => {
  it("measures each loaded skinned scene once while keeping placements independent", async () => {
    const geometry = new THREE.BoxGeometry(2, 4, 6);
    const count = geometry.getAttribute("position").count;
    const weights = new Float32Array(count * 4);
    for (let i = 0; i < count; ++i) weights[i * 4] = 1;
    geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
    geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
    const mesh = new THREE.SkinnedMesh(geometry);
    const bone = new THREE.Bone();
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    bone.position.y = 3;
    const scene = new THREE.Group().add(mesh);
    const animations = [new THREE.AnimationClip("Idle", 1, [])];
    const url = "fixture://skinned.glb";
    const walk = vi.spyOn(THREE.SkinnedMesh.prototype, "getVertexPosition");
    generatedGltfCache.set(url, Promise.resolve({ scene, animations }));
    try {
      const [a, b] = await Promise.all([loadGeneratedGltfObject(url), loadGeneratedGltfObject(url)]);
      expect(a.bounds.min.y).toBe(1);
      expect(b.bounds.max.y).toBe(5);
      expect(a.animations).toEqual(animations);
      expect(a.model.getObjectByProperty("isBone", true)).not.toBe(b.model.getObjectByProperty("isBone", true));
      const fitted = fitModelToHeight(b.model, 8, b.bounds);
      expect(fittedModelDimensions(fitted)).toEqual({ width: 4, height: 8, depth: 12 });
      a.bounds.makeEmpty();
      expect(b.bounds.isEmpty()).toBe(false);
      expect((await loadGeneratedGltfObject(url)).bounds.min.y).toBe(1);
      expect(walk).toHaveBeenCalledTimes(count);

      const replacement = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)));
      generatedGltfCache.set(url, Promise.resolve({ scene: replacement, animations: [] }));
      expect((await loadGeneratedGltfObject(url)).bounds.min.y).toBe(-1);
    } finally {
      generatedGltfCache.delete(url);
      walk.mockRestore();
    }
  });

  it("classifies unicorn assets as animals", () => {
    expect(inferGeneratedKind("Stylized Fantasy Unicorn", "visitor")).toBe("animal");
  });

  it("renders failed assets as an explicit broken-asset marker", () => {
    const thing: GeneratedThing = {
      id: "asset-unicorn",
      kind: "animal",
      prompt: "Stylized Fantasy Unicorn",
      creatorId: "visitor",
      position: { x: 0, y: 0, z: 0 },
      rotationY: 0,
      scale: 1,
      color: 0xb9824b,
      verticalOffset: 0,
      generationStatus: "failed",
    };

    const mesh = createGeneratedMesh(thing);

    expect(mesh.userData.failedAsset).toBe(true);
    expect(mesh.children.length).toBeGreaterThanOrEqual(4);
  });

  it("frustum-culls fitted static meshes but keeps skinned meshes conservative", () => {
    const model = new THREE.Group();
    const staticMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    const skinnedGeometry = new THREE.BoxGeometry(1, 1, 1);
    const skinnedVertexCount = skinnedGeometry.getAttribute("position").count;
    const skinIndices = new Uint16Array(skinnedVertexCount * 4);
    const skinWeights = new Float32Array(skinnedVertexCount * 4);
    for (let i = 0; i < skinnedVertexCount; i++) skinWeights[i * 4] = 1;
    skinnedGeometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
    skinnedGeometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));
    const skinnedMesh = new THREE.SkinnedMesh(skinnedGeometry, new THREE.MeshBasicMaterial());
    const bone = new THREE.Bone();
    skinnedMesh.add(bone);
    skinnedMesh.bind(new THREE.Skeleton([bone]));
    model.add(staticMesh, skinnedMesh);

    fitModelToHeight(model, 2);

    expect(staticMesh.frustumCulled).toBe(true);
    expect(skinnedMesh.frustumCulled).toBe(false);
  });

  it("keeps fitted visual grounding independent from repeated world placement", () => {
    const source = new THREE.Group();
    source.name = "offset-asset";
    source.scale.setScalar(1.5);
    const visual = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2));
    visual.position.set(8, 12, -5);
    source.add(visual);

    const fitted = fitModelToHeight(source, 2);
    expect(fitted).not.toBe(source);
    expect(source.scale.x).toBeCloseTo(1.5, 6);

    placeObjectAboveGround(fitted, { x: 40, y: 7.25, z: -12 });
    let bounds = new THREE.Box3().setFromObject(fitted);
    let center = bounds.getCenter(new THREE.Vector3());
    expect(bounds.min.y).toBeCloseTo(7.25, 6);
    expect(center.x).toBeCloseTo(40, 6);
    expect(center.z).toBeCloseTo(-12, 6);

    placeObjectAboveGround(fitted, { x: -3, y: 19.5, z: 4 });
    bounds = new THREE.Box3().setFromObject(fitted);
    center = bounds.getCenter(new THREE.Vector3());
    expect(bounds.min.y).toBeCloseTo(19.5, 6);
    expect(center.x).toBeCloseTo(-3, 6);
    expect(center.z).toBeCloseTo(4, 6);
  });

  it("keeps fitted dimensions stable through rotation and proportional through later resizing", () => {
    const source = new THREE.Group();
    source.add(new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6)));
    const fitted = fitModelToHeight(source, 2);

    expect(fittedModelDimensions(fitted)).toEqual({ width: 1, height: 2, depth: 3 });
    fitted.rotation.y = Math.PI / 3;
    fitted.scale.setScalar(1.75);
    expect(fittedModelDimensions(fitted)).toEqual({ width: 1.75, height: 3.5, depth: 5.25 });
  });

  it("reports animation capability from the actually loaded render variant", () => {
    const staticLod = new THREE.Group();
    const animatedVariant = new THREE.Group();
    animatedVariant.userData.animations = [new THREE.AnimationClip("Idle", 1, [])];

    expect(generatedModelHasRuntimeAnimations(staticLod)).toBe(false);
    expect(generatedModelHasRuntimeAnimations(animatedVariant)).toBe(true);
  });
});
