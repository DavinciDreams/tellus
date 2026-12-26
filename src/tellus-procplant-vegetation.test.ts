import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { makeProcPlantModelUrl, parseProceduralModelUrl } from "./tellus-procedural-assets";
import {
  buildProcPlantInstancedParts,
  buildProcPlantGraph,
  buildProcPlantTemplate,
  buildProcPlantRuntimePackage,
  branchModuleSpreadForGenome,
  createProcPlantInstanceGeometry,
  defaultPlantEnvironment,
  procPlantPresets,
  resolveProcPlantCommunity,
  type ProcPlantTemplate,
} from "./tellus-procplants";
import {
  PROCPLANT_PLACEABLE_CATALOG,
  ECOLOGY_BIOME_OPTIONS,
  GLOBAL_DEFAULT_EXCLUDED_PROCPLANT_PRESETS,
  GLOBAL_DEFAULT_FERN_ASSET_IDS,
  biomePatchForEcology,
  biomePatchForPaint,
  biomePatchesForEcologyBiome,
  biomePatchesForPaint,
  genomeForBiomePatch,
  procPlantPlaceableById,
  treeBackendForBiomePatch,
} from "./tellus-procplant-biomes";
import {
  buildingMaterialForEcology,
  resolveEcologySample,
  worldBiomeCellBounds,
  worldBiomeCellCoordinates,
} from "./tellus-ecology";
import {
  buildCheapTreeTemplate,
  branchModuleLodForTree,
  createProcPlantVegetation,
  groundPlantDistanceDensity,
  procPlantBranchRadialSegments,
  procPlantUsesHorizonSilhouette,
  procPlantTemplateFromAssetTemplate,
  procPlantChunkSeed,
  shouldUseCheapDistantTree,
} from "./tellus-procplant-vegetation";

const leafGeometry = (
  shape: Parameters<typeof createProcPlantInstanceGeometry>[1]["leaf"]["shape"],
  widthRatio: number,
  serration = 0,
  curl = 0,
  venation = 0.5,
) => createProcPlantInstanceGeometry("leaf", {
  ...procPlantPresets.phiFern!,
  leaf: {
    ...procPlantPresets.phiFern!.leaf,
    shape,
    widthRatio,
    serration,
    curl,
    venation,
  },
});

const geometryRows = (positions: THREE.BufferAttribute) => {
  const rows = new Map<number, THREE.Vector3[]>();
  for (let index = 0; index < positions.count; index++) {
    const point = new THREE.Vector3().fromBufferAttribute(positions, index);
    const key = Number(point.y.toFixed(6));
    const row = rows.get(key) ?? [];
    row.push(point);
    rows.set(key, row);
  }
  return [...rows.entries()].sort(([left], [right]) => left - right);
};

const middleLeafFold = (positions: THREE.BufferAttribute) => {
  const rows = geometryRows(positions);
  const [, row] = rows.reduce((closest, entry) =>
    Math.abs(entry[0] - 0.5) < Math.abs(closest[0] - 0.5) ? entry : closest);
  const left = row.reduce((best, point) => point.x < best.x ? point : best);
  const right = row.reduce((best, point) => point.x > best.x ? point : best);
  const midrib = row.reduce((best, point) => Math.abs(point.x) < Math.abs(best.x) ? point : best);
  return midrib.z - (left.z + right.z) * 0.5;
};
import { vegetationHorizonPrefetchOffsets } from "./tellus-vegetation-view-priority";
import { treeTemplateFromSpecies } from "./tellus-tree-gen";
import { SEA_LEVEL } from "./tellus-constants";
import type { TellusBiomeMixDefinition } from "./tellus-biome-mix";
import type { EcologyBiomeId } from "./tellus-ecology";

const templateBounds = (template: ProcPlantTemplate) => {
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < template.pos.length; i += 3) {
    min.x = Math.min(min.x, template.pos[i]!);
    min.y = Math.min(min.y, template.pos[i + 1]!);
    min.z = Math.min(min.z, template.pos[i + 2]!);
    max.x = Math.max(max.x, template.pos[i]!);
    max.y = Math.max(max.y, template.pos[i + 1]!);
    max.z = Math.max(max.z, template.pos[i + 2]!);
  }
  return { min, max, width: max.x - min.x, height: max.y - min.y, depth: max.z - min.z };
};

describe("procplant vegetation", () => {
  it("can hide cached outdoor vegetation while an interior is active", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-interior-visibility-test",
      sampleHeight: () => 0,
      samplePaint: () => "meadow",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 0,
    });
    const root = scene.getObjectByName("tellus-procplant-vegetation") as THREE.Group;
    const shadowRoot = scene.getObjectByName("tellus-canopy-shadow-proxies") as THREE.Group;

    vegetation.setVisible(false);
    expect(root.visible).toBe(false);
    expect(shadowRoot.visible).toBe(false);
    vegetation.setVisible(true);
    expect(root.visible).toBe(true);
    expect(shadowRoot.visible).toBe(true);

    vegetation.dispose();
  });

  it("keeps nearby branch trunks round independently of compute-pressure LOD", () => {
    expect(procPlantBranchRadialSegments(0, 0)).toBe(8);
    expect(procPlantBranchRadialSegments(0, 1)).toBe(6);
    expect(procPlantBranchRadialSegments(1, 0)).toBe(6);
    expect(procPlantBranchRadialSegments(2, 0)).toBe(5);
  });

  it("protects nearby branch-module crowns from chunk and low-FPS LOD pressure", () => {
    const detailDistance = 72;

    // Near trees can simplify their connected crown once, but cannot collapse to sparse LOD2.
    expect(branchModuleLodForTree(2, 12, detailDistance, 20)).toBe(1);
    expect(branchModuleLodForTree(2, 30, detailDistance, 20)).toBe(1);
    expect(branchModuleLodForTree(0, 12, detailDistance, 60)).toBe(0);
    // Far trees still respond to the existing chunk, distance, and low-FPS pressure.
    expect(branchModuleLodForTree(0, 52, detailDistance, 20)).toBe(2);
    expect(branchModuleLodForTree(1, 52, detailDistance, 60)).toBe(1);
  });

  it("keeps conifer sprays full-sized and distributed through the crown", () => {
    const base = procPlantPresets.alpineFir;
    const baseline = buildProcPlantGraph({
      ...base,
      foliage: { ...base.foliage!, mass: 1, tipBias: 0, size: 1 },
    }, 73);
    const curated = buildProcPlantGraph({
      ...base,
      foliage: { ...base.foliage!, mass: 1, tipBias: 0.9, size: 0.25 },
    }, 73);
    const baselineSprays = baseline.organs.filter((organ) => organ.kind === "coniferSpray");
    const curatedSprays = curated.organs.filter((organ) => organ.kind === "coniferSpray");

    expect(curatedSprays.length).toBeGreaterThan(8);
    expect(curatedSprays.length).toBe(baselineSprays.length);
    // Canonical v3 conifers deliberately mix branch-relative leaf cards with spray clusters.
    expect(curated.organs.some((organ) => organ.kind === "leaf")).toBe(true);
    expect(Math.min(...curatedSprays.map((organ) => organ.t))).toBeLessThan(0.26);
    for (let index = 0; index < curatedSprays.length; index++) {
      expect(curatedSprays[index]!.scale).toBeCloseTo(baselineSprays[index]!.scale, 6);
    }
  });

  it("uses global mix colors as flat overrides for black asset LOD materials", () => {
    const color = new THREE.Color(0x4f8f3d);
    const template = procPlantTemplateFromAssetTemplate({
      version: 1,
      vertexCount: 3,
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
      colors: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      indices: [0, 1, 2],
    }, 0x4f8f3d);

    for (let index = 0; index < template.col.length; index += 3) {
      expect(template.col[index]).toBeCloseTo(color.r, 5);
      expect(template.col[index + 1]).toBeCloseTo(color.g, 5);
      expect(template.col[index + 2]).toBeCloseTo(color.b, 5);
    }
  });

  it("never replaces distant ground plants with a tree silhouette", () => {
    expect(shouldUseCheapDistantTree(procPlantPresets.desertRosette.habit, false, 1.25)).toBe(false);
    expect(shouldUseCheapDistantTree("flower", false, 4)).toBe(false);
    expect(shouldUseCheapDistantTree("shrub", false, 4)).toBe(false);
    expect(shouldUseCheapDistantTree("palm", false, 8)).toBe(false);
    expect(shouldUseCheapDistantTree("tree", false, 4)).toBe(true);
    expect(shouldUseCheapDistantTree("conifer", false, 4)).toBe(true);
    expect(shouldUseCheapDistantTree("tree", true, 4)).toBe(false);
  });

  it("limits the WebGL horizon tier to tree-form vegetation", () => {
    expect(procPlantUsesHorizonSilhouette("tree")).toBe(true);
    expect(procPlantUsesHorizonSilhouette("conifer")).toBe(true);
    expect(procPlantUsesHorizonSilhouette("palm")).toBe(true);
    expect(procPlantUsesHorizonSilhouette("shrub")).toBe(false);
    expect(procPlantUsesHorizonSilhouette("fern")).toBe(false);
    expect(procPlantUsesHorizonSilhouette("flower")).toBe(false);
    expect(procPlantUsesHorizonSilhouette("grass")).toBe(false);
  });

  it("gives a custom conifer genome the conifer cutout silhouette even when its id doesn't look like a species name", () => {
    // A mutation genome exported from the biome mixer can have any id (e.g. "branchModules-excurrent-conifer"),
    // not a recognizable species name like "balsamFir" — habit must be the authoritative signal for the
    // cheap/distant silhouette, or a real conifer silently falls back to the generic broadleaf lollipop shape.
    const conifer = buildCheapTreeTemplate("branchModules-excurrent-conifer", "conifer");
    const knownConifer = buildCheapTreeTemplate("balsamFir", "conifer");
    const broadleaf = buildCheapTreeTemplate("someUnrecognizedTreeId", "tree");

    expect(conifer.pos.length).toBe(knownConifer.pos.length);
    expect(conifer.pos.length).not.toBe(broadleaf.pos.length);
  });

  it("batches deterministic horizon trees beyond the detailed vegetation porch", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 500);
    camera.position.set(0, 4, 0);
    camera.lookAt(0, 4, -1);
    camera.updateMatrixWorld(true);
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      worldId: "chunked-horizon-tree-test",
      sampleHeight: () => 10,
      samplePaint: () => "desert-sand",
      bounds: { minX: -160, maxX: 160, minZ: -240, maxZ: -82 },
      densityMultiplier: 1,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-horizon-tree-test",
        updatedAt: new Date(0).toISOString(),
        mixesByEcologyBiome: {},
        mixesByTerrainPaint: {
          "desert-sand": {
            version: 1,
            id: "horizon-acacia",
            label: "Horizon acacia",
            source: "terrain-paint",
            terrainPaint: "desert-sand",
            targetTerrainPaint: "desert-sand",
            seed: 1,
            density: 1,
            diversity: 1,
            targetVerticesPerChunk: 12_000,
            entries: [{
              id: "horizon-acacia-entry",
              label: "Acacia",
              source: "preset",
              presetId: "acaciaUmbrella",
              weight: 1,
              density: 1,
              scale: 5.8,
              environment: { light: 0.9, moisture: 0.2, crowding: 0.1, biomeWarmth: 0.9 },
              seed: 2,
              enabled: true,
            }],
          },
        },
      },
    });

    for (let index = 0; index < 180 && vegetation.stats().horizonTrees === 0; index++) {
      vegetation.update(0, 0, 10, 60, 1_000 + index * 900);
    }
    const stats = vegetation.stats();
    const horizon = scene.getObjectByName("tellus-procplant-horizon");
    const horizonMeshes = horizon?.children.filter((child) => child instanceof THREE.InstancedMesh) ?? [];

    expect(stats.horizonTrees).toBeGreaterThan(0);
    expect(stats.horizonDraws).toBe(1);
    expect(stats.lod3).toBeGreaterThan(0);
    expect(stats.grassInstances).toBe(0);
    expect(horizonMeshes).toHaveLength(stats.horizonDraws);
    expect(horizonMeshes.every((mesh) => mesh.castShadow === false)).toBe(true);
    const genericAcaciaVertices = buildCheapTreeTemplate("sassafras", "tree").pos.length / 3;
    expect(horizonMeshes.some((mesh) => (
      mesh.geometry.getAttribute("position")?.count ?? 0
    ) > genericAcaciaVertices)).toBe(true);
    expect(horizonMeshes.every((mesh) => (
      (mesh.geometry.getIndex()?.count ?? 0) / 3
    ) < 2_000)).toBe(true);

    // Horizon silhouettes must match the height of the Weber-Penn mesh this preset renders up close
    // (entry scale 5.8 x stable scale 1.85 x per-tree jitter), not a unit-normalised stand-in.
    const nearStems = buildProcPlantInstancedParts(procPlantPresets.acaciaUmbrella!, 0, defaultPlantEnvironment()).stems;
    let nearMinY = Infinity;
    let nearMaxY = -Infinity;
    for (let index = 1; index < nearStems.pos.length; index += 3) {
      nearMinY = Math.min(nearMinY, nearStems.pos[index]!);
      nearMaxY = Math.max(nearMaxY, nearStems.pos[index]!);
    }
    const nearHeight = nearMaxY - nearMinY;
    const instanceMatrix = new THREE.Matrix4();
    const instanceScale = new THREE.Vector3();
    for (const mesh of horizonMeshes as THREE.InstancedMesh[]) {
      mesh.geometry.computeBoundingBox();
      const templateHeight = mesh.geometry.boundingBox!.max.y - mesh.geometry.boundingBox!.min.y;
      for (let index = 0; index < mesh.count; index++) {
        mesh.getMatrixAt(index, instanceMatrix);
        instanceScale.setFromMatrixScale(instanceMatrix);
        const worldHeight = templateHeight * instanceScale.y;
        expect(worldHeight).toBeGreaterThan(nearHeight * 5.8 * 1.85 * 0.88);
        expect(worldHeight).toBeLessThan(nearHeight * 5.8 * 1.85 * 1.26);
      }
    }

    vegetation.dispose();
  });

  it("bounds retained horizon chunks and prunes stale turn queues", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 500);
    camera.position.set(0, 4, 0);
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      worldId: "chunked-horizon-turn-bound-test",
      sampleHeight: () => 10,
      samplePaint: () => "desert-sand",
      bounds: { minX: -320, maxX: 320, minZ: -320, maxZ: 320 },
      densityMultiplier: 0,
    });

    for (let octant = 0; octant < 8; octant++) {
      const angle = -Math.PI / 2 + octant * Math.PI / 4;
      camera.lookAt(Math.cos(angle), 4, Math.sin(angle));
      camera.updateMatrixWorld(true);
      vegetation.update(0, 0, 10, 60, 1_000 + octant * 100);
    }
    const stats = vegetation.stats();

    // 49 base chunks + at most eight 8-chunk detail porches + the hard 84-chunk horizon cap.
    expect(stats.chunks).toBeLessThanOrEqual(197);
    expect(stats.lod3).toBeLessThanOrEqual(84);
    expect(stats.queuedRebuilds).toBeLessThanOrEqual(197);

    vegetation.dispose();
  });

  it("does not render unbounded asset templates in LOD3 horizon chunks", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 500);
    camera.position.set(0, 4, 0);
    camera.lookAt(0, 4, -1);
    camera.updateMatrixWorld(true);
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      worldId: "chunked-asset-horizon-bound-test",
      sampleHeight: () => 10,
      samplePaint: () => "desert-sand",
      bounds: { minX: -160, maxX: 160, minZ: -240, maxZ: -82 },
      densityMultiplier: 1,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-asset-horizon-bound-test",
        updatedAt: new Date(0).toISOString(),
        mixesByEcologyBiome: {},
        mixesByTerrainPaint: {
          "desert-sand": {
            version: 1,
            id: "asset-only-horizon",
            label: "Asset-only horizon",
            source: "terrain-paint",
            terrainPaint: "desert-sand",
            targetTerrainPaint: "desert-sand",
            seed: 1,
            density: 1,
            diversity: 1,
            targetVerticesPerChunk: 12_000,
            entries: [{
              id: "unbounded-asset-entry",
              label: "Unbounded asset",
              source: "asset",
              asset: {
                kind: "glb",
                name: "unbounded.glb",
                runtimeOnly: false,
                template: {
                  version: 1,
                  vertexCount: 3,
                  positions: [0, 0, 0, 1, 0, 0, 0, 2, 0],
                  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
                  colors: [0.2, 0.7, 0.25, 0.2, 0.7, 0.25, 0.2, 0.7, 0.25],
                  indices: [0, 1, 2],
                },
              },
              weight: 1,
              density: 1,
              scale: 8,
              environment: { light: 0.9, moisture: 0.2, crowding: 0.1, biomeWarmth: 0.9 },
              seed: 2,
              enabled: true,
            }],
          },
        },
      },
    });

    for (let index = 0; index < 180 && (index === 0 || vegetation.stats().queuedRebuilds > 0); index++) {
      vegetation.update(0, 0, 10, 60, 1_000 + index * 900);
    }
    const root = scene.getObjectByName("tellus-procplant-vegetation");
    let renderedMeshes = 0;
    root?.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.InstancedMesh) renderedMeshes++;
    });
    const stats = vegetation.stats();

    expect(stats.lod3).toBeGreaterThan(0);
    expect(stats.horizonTrees).toBe(0);
    expect(stats.plants).toBe(0);
    expect(stats.stemTriangles).toBe(0);
    expect(renderedMeshes).toBe(0);

    vegetation.dispose();
  });

  it("bounds manual tree placements and omits manual ground plants in LOD3 horizon chunks", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 500);
    camera.position.set(0, 4, 0);
    camera.lookAt(0, 4, -1);
    camera.updateMatrixWorld(true);
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      worldId: "chunked-manual-horizon-bound-test",
      sampleHeight: () => 10,
      samplePaint: () => "desert-sand",
      bounds: { minX: -160, maxX: 160, minZ: -240, maxZ: -82 },
      densityMultiplier: 0,
    });
    const offsets = vegetationHorizonPrefetchOffsets(0, -1, 3).slice(0, 3);
    const placements = [
      { id: "manual-horizon-oak", presetId: "oakCanopy", seed: 11, scale: 14 },
      { id: "manual-horizon-fir", presetId: "alpineFir", seed: 22, scale: 14 },
      { id: "manual-horizon-grass", presetId: "furGrass", seed: 33, scale: 1 },
    ];
    placements.forEach((placement, index) => {
      const offset = offsets[index]!;
      expect(vegetation.placeManualPlant({
        ...placement,
        x: offset.dx * 16 + 8,
        z: offset.dz * 16 + 8,
      }, { persist: false })).toBe(true);
    });

    for (let index = 0; index < 240 && (
      index === 0 || vegetation.stats().horizonTrees < 2 || vegetation.stats().queuedRebuilds > 0
    ); index++) {
      vegetation.update(0, 0, 10, 60, 1_000 + index * 900);
    }
    const stats = vegetation.stats();
    const root = scene.getObjectByName("tellus-procplant-vegetation");
    const horizon = scene.getObjectByName("tellus-procplant-horizon");
    const horizonMeshes = horizon?.children.filter(
      (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh,
    ) ?? [];
    let detailedMeshes = 0;
    for (const child of root?.children ?? []) {
      if (child === horizon) continue;
      child.traverse((descendant) => {
        if (descendant instanceof THREE.Mesh || descendant instanceof THREE.InstancedMesh) detailedMeshes++;
      });
    }

    expect(stats.manualPlants).toBe(3);
    expect(stats.horizonTrees).toBe(2);
    expect(stats.horizonDraws).toBe(2);
    expect(stats.plants).toBe(2);
    expect(stats.instances).toBe(0);
    expect(stats.grassInstances).toBe(0);
    expect(stats.stemTriangles).toBeGreaterThan(0);
    expect(stats.stemTriangles).toBeLessThan(4_000);
    expect(horizonMeshes).toHaveLength(2);
    expect(horizonMeshes.every((mesh) => (
      (mesh.geometry.getIndex()?.count ?? 0) / 3
    ) < 2_000)).toBe(true);
    expect(detailedMeshes).toBe(0);

    vegetation.dispose();
  });

  it("uses the dense authored conifer throughout the alpine mix", () => {
    const scene = new THREE.Scene();
    const alpineEcology = resolveEcologySample({
      seed: 1,
      x: 0,
      z: 0,
      height: 40,
      slope: 0.4,
      terrainPaint: "snow",
    });
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-conifer-spray-test",
      sampleHeight: () => 40,
      samplePaint: () => "snow",
      sampleEcology: () => alpineEcology,
      bounds: { minX: -64, maxX: 64, minZ: -64, maxZ: 64 },
      densityMultiplier: 4,
    });

    // Hold a fixed position and advance past travel mode so the authored replacement graph is built.
    for (let i = 0; i < 40; i++) {
      vegetation.update(0, 0, 1, 60, 1000 + i * 900);
    }
    expect(vegetation.stats().plants).toBeGreaterThan(0);
    expect(vegetation.stats().stemTriangles).toBeGreaterThan(0);

    const sprayGeometry = createProcPlantInstanceGeometry("coniferSpray", procPlantPresets.phiFern!);
    const meshes: THREE.InstancedMesh[] = [];
    scene.traverse((child) => {
      if (child instanceof THREE.InstancedMesh) meshes.push(child);
    });
    const hasSprayMesh = meshes.some(
      (mesh) => mesh.geometry.getAttribute("position").count === sprayGeometry.getAttribute("position").count,
    );
    const hasProcplantLeafCard = meshes.some((mesh) => {
      const count = mesh.geometry.getAttribute("position").count;
      // A "fan"/"ovate"/etc leaf card from the package prototype has a much smaller, odd
      // (2*segments+2) vertex count than the multi-plate conifer spray mesh.
      return count === leafGeometry("fan", 1, 0, 0).getAttribute("position").count;
    });

    // Every alpine tree slot uses the canonical mixed conifer graph. Both package instance kinds must
    // reach Tellus dispatch; zero branch LOD trees proves the sparse mutation is gone.
    expect(hasSprayMesh).toBe(true);
    expect(hasProcplantLeafCard).toBe(true);
    expect(vegetation.stats().branchLod0 + vegetation.stats().branchLod1 + vegetation.stats().branchLod2)
      .toBe(0);

    vegetation.dispose();
  });

  it("builds reusable deciduous leaf cards as folded surfaces with a narrow petiole", () => {
    const geometry = leafGeometry("ovate", 0.54, 0.12, 0.09, 0.66);
    const repeated = leafGeometry("ovate", 0.54, 0.12, 0.09, 0.66);
    const positions = geometry.getAttribute("position") as THREE.BufferAttribute;
    const normals = geometry.getAttribute("normal") as THREE.BufferAttribute;
    const rows = geometryRows(positions);

    expect(Array.from(positions.array)).toEqual(
      Array.from((repeated.getAttribute("position") as THREE.BufferAttribute).array),
    );
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect((geometry.getIndex()?.count ?? 0) / 3).toBeLessThanOrEqual(44);

    const rowWidth = (row: THREE.Vector3[]) =>
      Math.max(...row.map((point) => point.x)) - Math.min(...row.map((point) => point.x));
    const widestRow = Math.max(...rows.map(([, row]) => rowWidth(row)));
    expect(widestRow).toBeGreaterThan(rowWidth(rows[0]![1]) * 10);
    expect(rows[0]![0]).toBeCloseTo(0, 8);
    expect(rows[rows.length - 1]![0]).toBeCloseTo(1, 8);
    expect(middleLeafFold(positions)).toBeGreaterThan(0.02);

    const normalDirections = new Set(
      Array.from({ length: normals.count }, (_, index) =>
        `${normals.getX(index).toFixed(3)}:${normals.getY(index).toFixed(3)}:${normals.getZ(index).toFixed(3)}`),
    );
    expect(normalDirections.size).toBeGreaterThan(4);
  });

  it("uses authored venation to deepen the midrib fold without changing the leaf budget", () => {
    const subtle = leafGeometry("round", 0.68, 0.22, 0.06, 0.1);
    const pronounced = leafGeometry("round", 0.68, 0.22, 0.06, 0.9);
    const subtlePositions = subtle.getAttribute("position") as THREE.BufferAttribute;
    const pronouncedPositions = pronounced.getAttribute("position") as THREE.BufferAttribute;
    expect(middleLeafFold(pronouncedPositions)).toBeGreaterThan(middleLeafFold(subtlePositions) * 1.8);
    expect(pronouncedPositions.count).toBe(subtlePositions.count);
    expect(pronounced.getIndex()?.count).toBe(subtle.getIndex()?.count);
  });

  it("reduces distant ground-plant density without removing the population", () => {
    expect(groundPlantDistanceDensity("tropical", 30, false)).toBe(1);
    expect(groundPlantDistanceDensity("flower", 50, false)).toBeLessThan(1);
    expect(groundPlantDistanceDensity("flower", 50, false)).toBeGreaterThan(0.22);
    expect(groundPlantDistanceDensity("fern", 200, true)).toBeCloseTo(0.22, 5);
    expect(groundPlantDistanceDensity("shrub", 100, false)).toBe(1);
    expect(groundPlantDistanceDensity("palm", 100, false)).toBe(1);
    expect(groundPlantDistanceDensity("tree", 100, false)).toBe(1);
  });
  it("gives shrub-habit presets enough branch structure and density to read as a bush, not a single stalk", () => {
    const understoryShrub = buildProcPlantTemplate(procPlantPresets.understoryShrub, 1, defaultPlantEnvironment());
    const roseBush = buildProcPlantTemplate(procPlantPresets.roseBush, 1, defaultPlantEnvironment());
    // A single unbranched stalk would produce roughly genome.nodeCount stems; a real bush needs several
    // multiples of that from repeated branching off the main stem.
    expect(understoryShrub.stats.stems).toBeGreaterThan(procPlantPresets.understoryShrub.nodeCount);
    expect(understoryShrub.stats.leaves).toBeGreaterThan(procPlantPresets.understoryShrub.nodeCount);
    expect(roseBush.stats.stems).toBeGreaterThan(procPlantPresets.roseBush.nodeCount * 2);
    expect(roseBush.stats.leaves).toBeGreaterThan(procPlantPresets.roseBush.nodeCount * 2);
  });

  it("keeps expensive authored-only plants out of global biome defaults", () => {
    const paints = [
      "meadow", "flowers", "grass", "beach", "dirt", "forest-floor", "desert-sand",
      "rock", "snow", "stone", "gravel", "jungle-moss", "brick",
    ] as const;
    const patches = [
      ...paints.flatMap((paint) => biomePatchesForPaint(paint, 17)),
      ...ECOLOGY_BIOME_OPTIONS.flatMap((biome) => biomePatchesForEcologyBiome(biome, 23, 20)),
    ];
    expect([...GLOBAL_DEFAULT_EXCLUDED_PROCPLANT_PRESETS]).toEqual([
      "phiFern",
      "acaciaUmbrella",
      "blueSpruce",
    ]);
    for (const patch of patches) {
      expect(GLOBAL_DEFAULT_EXCLUDED_PROCPLANT_PRESETS.has(patch.primary)).toBe(false);
      expect(patch.secondary && GLOBAL_DEFAULT_EXCLUDED_PROCPLANT_PRESETS.has(patch.secondary)).not.toBe(true);
    }
    const fernPatches = [
      ...biomePatchesForPaint("forest-floor", 17),
      ...biomePatchesForPaint("jungle-moss", 17),
    ].filter((patch) => Boolean(patch.asset));
    expect(new Set(fernPatches.map((patch) => patch.asset?.libraryId))).toEqual(
      new Set(GLOBAL_DEFAULT_FERN_ASSET_IDS),
    );
    expect(fernPatches.every((patch) => patch.asset?.lodPreference === "lod2")).toBe(true);
    expect(procPlantPlaceableById("phiFern")).toBeDefined();
    expect(procPlantPlaceableById("acaciaUmbrella")).toBeDefined();
    expect(procPlantPlaceableById("blueSpruce")).toBeDefined();
  });
  it("derives stable chunk seeds from world, chunk, and terrain revision", () => {
    const a = procPlantChunkSeed("chunked-64-main", 8, -3, 0);
    const b = procPlantChunkSeed("chunked-64-main", 8, -3, 0);
    const otherChunk = procPlantChunkSeed("chunked-64-main", 9, -3, 0);
    const otherRevision = procPlantChunkSeed("chunked-64-main", 8, -3, 1);

    expect(a).toBe(b);
    expect(a).not.toBe(otherChunk);
    expect(a).not.toBe(otherRevision);
  });

  it("maps terrain paint to compact biome patches and genomes", () => {
    const flowers = biomePatchForPaint("flowers", 1234);
    const beach = biomePatchForPaint("beach", 1234);

    expect(["daylilyFlower", "foxgloveSpike", "laceUmbel", "hillCherry"]).toContain(flowers?.primary);
    expect(beach).toBeTruthy();
    expect(beach?.primary).not.toBe("foldedPalm");
    expect(["reedSedge", "desertRosette"]).toContain(beach?.primary);
    expect(biomePatchForPaint("stone", 1234)).toBeNull();
    expect(biomePatchForPaint("brick", 1234)).toBeNull();
    expect(biomePatchForPaint("gravel", 1234)).toBeTruthy();
    expect(biomePatchForPaint(null, 1234)).toBeNull();

    const genome = genomeForBiomePatch(flowers!);
    expect(genome.id).toBeTruthy();
  });

  it("can route biome tree patches to wrapped L-system tree archetypes", () => {
    const seeds = Array.from(
      { length: 4096 },
      (_, index) => procPlantChunkSeed("chunked-tree-biome-test", index % 64, Math.floor(index / 64), 0) ^ Math.imul(index + 1, 0x9e3779b1),
    );
    const grassTree = seeds
      .map((seed) => biomePatchForPaint("grass", seed))
      .find((patch) => patch && treeBackendForBiomePatch(patch));
    const snowTree = seeds
      .map((seed) => biomePatchForPaint("snow", seed))
      .find((patch) => patch && treeBackendForBiomePatch(patch));

    expect(grassTree).toBeTruthy();
    expect(snowTree).toBeTruthy();
    expect(treeBackendForBiomePatch(grassTree!)?.species).toMatch(/cambridgeOak|silverBirch/);
    expect(treeBackendForBiomePatch(snowTree!)?.species).toMatch(/balsamFir|douglasFir/);
    expect(grassTree!.scale).toBeGreaterThanOrEqual(11.5);
    expect(snowTree!.scale).toBeGreaterThanOrEqual(14.5);
  });

  it("can apply procplant foliage mass to wrapped L-system tree templates", () => {
    const fixtureBudget = {
      radialSegments: 3,
      branchSamples: 1,
      maxBranchDepth: 2,
      maxStems: 20,
      maxLeaves: 48,
      leafScaleMultiplier: 2.4,
    } as const;
    const sparse = treeTemplateFromSpecies("balsamFir", 123, {
      ...fixtureBudget,
    });
    const full = treeTemplateFromSpecies("balsamFir", 123, {
      ...fixtureBudget,
      foliageMass: 1,
      foliageClusterDensity: 1.25,
      foliageTipBias: 0.35,
    });

    expect(full.idx.length).toBeGreaterThan(sparse.idx.length);
    expect(full.idx.length).toBeLessThanOrEqual(sparse.idx.length + fixtureBudget.maxLeaves * 4 * 6);
  });

  it("renders grass presets as multi-shoot clumps for biome ground cover", () => {
    const built = buildProcPlantInstancedParts(procPlantPresets.furGrass, 1234);

    expect(procPlantPresets.furGrass.clump?.count).toBeGreaterThan(1);
    expect(built.instances.length).toBeGreaterThan((procPlantPresets.furGrass.grass?.blades ?? 0) * 3);
    expect(built.stats.instances).toBe(built.instances.length);
  });

  it("applies procplant tree realism traits to Weber-Penn genomes", () => {
    const baseGenome = procPlantPresets.oakCanopy;
    const fixtureGenome = {
      ...baseGenome,
      weberPenn: {
        ...baseGenome.weberPenn!,
        radialSegments: 3,
        branchSamples: 1,
        maxBranchDepth: 2,
        maxStems: 36,
        maxLeaves: 96,
      },
    };
    const compact = buildProcPlantTemplate({
      ...fixtureGenome,
      treeRealism: {
        crownSpread: 0,
        crownTaper: 0.9,
        trunkFlare: 0,
        trunkBend: 0,
        branchGnarl: 0,
        windFlex: 0.2,
        colorVariance: 0,
      },
    }, 99).template;
    const broad = buildProcPlantTemplate({
      ...fixtureGenome,
      treeRealism: {
        crownSpread: 1,
        crownTaper: 0.15,
        trunkFlare: 0.8,
        trunkBend: 0.3,
        branchGnarl: 0.5,
        windFlex: 0.7,
        colorVariance: 0.2,
      },
    }, 99).template;

    expect(templateBounds(broad).width).toBeGreaterThan(templateBounds(compact).width);
    expect(templateBounds(broad).depth).toBeGreaterThan(templateBounds(compact).depth);
    expect(broad.idx.length).toBe(compact.idx.length);
    expect(templateBounds(broad).width).toBeGreaterThan(templateBounds(compact).width * 1.1);
  });

  it("maps authored deciduous crown spread into live branch-module trees", () => {
    const oak = procPlantPresets.oakCanopy;
    const birch = procPlantPresets.birchGrove;

    expect(oak.tree?.crown).toBe("spreading");
    expect(branchModuleSpreadForGenome(oak)).toBeGreaterThan(1.25);
    expect(branchModuleSpreadForGenome(oak)).toBeGreaterThan(branchModuleSpreadForGenome(birch)!);

    const explicit = {
      ...oak,
      branchModules: {
        palette: "decurrent-broadleaf" as const,
        spread: 1.9,
      },
    };
    expect(branchModuleSpreadForGenome(explicit)).toBe(1.9);
  });

  it("passes branch-module preview spread through deterministically without changing geometry cost", () => {
    const previewGenome = {
      ...procPlantPresets.oakCanopy,
      weberPenn: undefined,
      tree: { ...procPlantPresets.oakCanopy.tree!, crown: "rounded" as const },
      branchModules: {
        palette: "decurrent-broadleaf" as const,
        moduleBudget: 132,
        levels: 4,
        branchDensity: 2.06,
        branchAngle: 0.99,
        droop: 0.18,
        tropism: 0.48,
        gnarliness: 0.38,
        junctionBlend: 0.23,
      },
    };
    const compactBuilt = buildProcPlantTemplate({
      ...previewGenome,
      branchModules: { ...previewGenome.branchModules, spread: 0.6 },
    }, 47);
    const broadBuilt = buildProcPlantTemplate({
      ...previewGenome,
      branchModules: { ...previewGenome.branchModules, spread: 1.46 },
    }, 47);
    const compact = compactBuilt.template;
    const broad = broadBuilt.template;
    const compactBounds = templateBounds(compact);
    const broadBounds = templateBounds(broad);
    expect([compactBounds.width, compactBounds.depth, broadBounds.width, broadBounds.depth].every(Number.isFinite)).toBe(true);
    expect(broad.idx.length).toBe(compact.idx.length);
  });

  it("scores ecological communities for biome and substrate suitability", () => {
    const taiga = resolveProcPlantCommunity({
      biome: "taiga",
      substrate: "granite",
      elevation: 0.62,
      slope: 0.22,
      warmth: 0.2,
      moisture: 0.62,
      seasonality: 0.74,
      salinity: 0,
      wind: 0.28,
      light: 0.72,
    }, 4);
    const estuary = resolveProcPlantCommunity({
      biome: "estuary",
      substrate: "silt",
      elevation: 0.04,
      slope: 0.04,
      warmth: 0.74,
      moisture: 0.92,
      seasonality: 0.28,
      salinity: 0.48,
      wind: 0.36,
      light: 0.76,
    }, 4);

    expect(taiga.map((entry) => entry.presetId)).toContain("alpineFir");
    expect(estuary.map((entry) => entry.presetId)).toContain("mangroveRoots");
    expect(taiga[0]?.score).toBeGreaterThan(0);
    expect(estuary[0]?.score).toBeGreaterThan(0);
  });

  it("resolves authored biome cells into shared plant and building ecology when the paint has no 1:1 biome mapping", () => {
    // "rock" isn't one of ECOLOGY_TERRAIN_PAINT_MAP's paints, so it carries no biome declaration of
    // its own — the authored cell is free to resolve the biome here.
    const ecology = resolveEcologySample({
      seed: 7,
      x: 144,
      z: 288,
      height: 3,
      terrainPaint: "rock",
      biomeCell: { cx: 1, cz: 3, biome: "estuary", intensity: 1 },
    });
    const patch = biomePatchForEcology(ecology, 7);

    expect(ecology.biome).toBe("estuary");
    expect(ecology.biomeWeights).toEqual({ estuary: 1 });
    expect(patch).toBeTruthy();
  });

  it("resolves an authored biome cell into the expected building material when paint carries no biome of its own", () => {
    // "dirt" now maps 1:1 to taiga (see the override test below), so use "brick" — plant-suppressing on
    // the live terrain-vegetation path, but resolveEcologySample itself doesn't apply that suppression —
    // to isolate the authored-cell fallback with the same clay substrate the original test exercised.
    const ecology = resolveEcologySample({
      seed: 7,
      x: 144,
      z: 288,
      height: 3,
      terrainPaint: "brick",
      biomeCell: { cx: 1, cz: 3, biome: "estuary", intensity: 1 },
    });

    expect(ecology.biome).toBe("estuary");
    expect(buildingMaterialForEcology(ecology, "simple-house")).toBe("brick-cottage");
  });

  it("lets a directly-painted biome override a stale authored biome cell", () => {
    // Repainting terrain is the player directly declaring a biome for that spot — it must win over
    // a coarser authored/evolved biome-cell assignment that hasn't been repainted to match, or
    // hand-painting terrain would silently leave the old biome (and its plant mix) in place.
    const ecology = resolveEcologySample({
      seed: 7,
      x: 144,
      z: 288,
      height: 3,
      terrainPaint: "flowers",
      biomeCell: { cx: 1, cz: 3, biome: "arctic-alpine", intensity: 1 },
    });

    expect(ecology.biome).toBe("estuary");
    expect(ecology.biomeWeights).toEqual({ estuary: 1 });
  });

  it("normalizes legacy server biome names into ecology biomes when the paint has no 1:1 biome mapping", () => {
    const ecology = resolveEcologySample({
      seed: 9,
      x: 0,
      z: 0,
      height: 8,
      terrainPaint: "rock",
      biomeCell: { cx: 0, cz: 0, biome: "forest", intensity: 1 },
    });

    expect(ecology.biome).toBe("temperate-rain-forest");
    expect(buildingMaterialForEcology(ecology, "simple-house")).toMatch(/shingle|timber-frame/);
  });

  it("maps finite and chunked world positions onto the authoritative 24 by 24 biome grid", () => {
    expect(worldBiomeCellCoordinates(0, 0, { chunkedWorldChunks: { w: 64, h: 64 } })).toEqual({ cx: 0, cz: 0 });
    expect(worldBiomeCellCoordinates(255, 511, { chunkedWorldChunks: { w: 64, h: 64 } })).toEqual({ cx: 0, cz: 1 });
    expect(worldBiomeCellCoordinates(256, 512, { chunkedWorldChunks: { w: 64, h: 64 } })).toEqual({ cx: 1, cz: 2 });
    expect(worldBiomeCellCoordinates(64 * 96, 64 * 96, { chunkedWorldChunks: { w: 64, h: 64 } })).toEqual({ cx: 23, cz: 23 });
    expect(worldBiomeCellCoordinates(-144, -144, { worldRadius: 144 })).toEqual({ cx: 0, cz: 0 });
    expect(worldBiomeCellCoordinates(0, 0, { worldRadius: 144 })).toEqual({ cx: 12, cz: 12 });
    expect(worldBiomeCellBounds(1, 2, { chunkedWorldChunks: { w: 64, h: 64 } })).toEqual({
      minX: 256,
      maxX: 512,
      minZ: 512,
      maxZ: 768,
    });
  });

  it("lets climate and substrate split one terrain paint into different biomes", () => {
    const coastal = resolveEcologySample({
      seed: 11,
      x: 0,
      z: 0,
      height: 0.5,
      terrainPaint: "beach",
    });
    const alpine = resolveEcologySample({
      seed: 11,
      x: 0,
      z: 900,
      height: 36,
      slope: 0.8,
      terrainPaint: "rock",
    });

    expect(coastal.biome).toBe("coastal");
    expect(alpine.biome).toBe("arctic-alpine");
    expect(buildingMaterialForEcology(coastal, "simple-house")).toBe("weathered-shingle");
    expect(buildingMaterialForEcology(alpine, "simple-house")).toBe("log-siding");
  });

  it("builds SpeedTree-like runtime packages with wind and LOD contracts", () => {
    const alpineFir = procPlantPresets.alpineFir;
    const runtime = buildProcPlantRuntimePackage({
      ...alpineFir,
      weberPenn: {
        ...alpineFir.weberPenn!,
        radialSegments: 3,
        branchSamples: 1,
        maxBranchDepth: 1,
        maxStems: 16,
        maxLeaves: 32,
      },
    }, 123);

    expect(runtime.architecture.backend).toBe("weber-penn");
    expect(runtime.architecture.species).toBe("balsamFir");
    expect(runtime.lods.map((lod) => lod.label)).toEqual(["full", "clustered", "billboard-cross", "impostor"]);
    expect(runtime.wind.leafFlutter).toBeGreaterThan(runtime.wind.trunkSway);
    expect(runtime.stats.triangles).toBeGreaterThan(0);
  });

  it("exposes procplant presets as placeable procedural model urls", () => {
    const daylily = procPlantPlaceableById("procplant-daylilyflower");

    expect(daylily?.presetId).toBe("daylilyFlower");
    expect(PROCPLANT_PLACEABLE_CATALOG.length).toBeGreaterThan(8);
    expect(procPlantPlaceableById("procplant-oakcanopy")?.scale).toBeGreaterThan(12);
    expect(procPlantPlaceableById("procplant-redwoodspire")?.scale).toBeGreaterThan(16);
    expect(procPlantPlaceableById("procplant-daylilyflower")?.scale).toBeLessThan(2);

    const parsed = parseProceduralModelUrl(makeProcPlantModelUrl("daylilyFlower", 42));
    expect(parsed?.archetypeId).toBe("procplant-daylilyflower");
    expect(parsed?.seed).toBe(42);
    expect(parsed?.procPlant?.presetId).toBe("daylilyFlower");
  });

  it("maps selected procplant picker entries to asset-store replacement models", () => {
    expect(procPlantPlaceableById("furGrass")?.assetStoreModelId).toBe("3e610d94-51a5-4257-9899-34f5c8eaa0bb");
    expect(procPlantPlaceableById("meadowFlower")?.assetStoreModelId).toBe("78f6d91e-7382-4760-903c-c1b73b9c38cd");
    expect(procPlantPlaceableById("foxgloveSpike")?.assetStoreModelId).toBe("cae23ae2-7392-4ace-baec-cfaf09423ae8");
    expect(procPlantPlaceableById("phiFern")?.assetStoreModelId).toBe("2b64b91a-cc16-4b03-afef-7f09cbf3a0cc");
    expect(procPlantPlaceableById("fanPalmUnderstory")?.assetStoreModelId).toBe("c2c100e2-df7c-4da7-96e3-b4dbe33645d9");
    expect(procPlantPlaceableById("agaveSucculent")?.assetStoreModelId).toBe("73fd0d30-9023-4c85-922c-7e56e6cd10e8");
    expect(procPlantPlaceableById("reedSedge")?.assetStoreModelId).toBe("f75adff3-7810-44ac-9c86-e183c19eb616");
    expect(procPlantPlaceableById("understoryShrub")?.assetStoreModelId).toBe("124d6b49-4d5e-4b05-bc81-848ef6f7377a");
  });

  it("renders manual procplant placements through the chunked vegetation system", () => {
    const scene = new THREE.Scene();
    let height = 1;
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-test",
      sampleHeight: () => height,
      samplePaint: () => "meadow",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 0,
    });

    expect(
      vegetation.placeManualPlant({
        id: "manual-daylily-1",
        presetId: "daylilyFlower",
        seed: 42,
        x: 1,
        z: 1,
        scale: 1,
      }),
    ).toBe(true);

    for (let i = 0; i < 8; i++) vegetation.update(0, 0, 1, 60, i * 16);
    const stats = vegetation.stats();

    expect(stats.manualPlants).toBe(1);
    expect(stats.plants).toBeGreaterThanOrEqual(1);
    expect(scene.children.some((child) => child.name === "tellus-procplant-vegetation")).toBe(true);

    height = 2;
    expect(
      vegetation.placeManualPlant({
        id: "manual-daylily-2",
        presetId: "daylilyFlower",
        seed: 43,
        x: 2,
        z: 2,
        scale: 1,
      }),
    ).toBe(true);
    for (let i = 0; i < 12 && vegetation.stats().plants < 2; i++) {
      vegetation.update(0, 0, 1, 60, 800 + i * 16);
    }
    expect(vegetation.stats().manualPlants).toBe(2);
    expect(vegetation.stats().plants).toBeGreaterThanOrEqual(2);

    vegetation.dispose();
  });

  it("renders fern instances with the dedicated broad frond geometry", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-fern-frond-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 0,
    });

    expect(vegetation.placeManualPlant({
      id: "manual-phi-fern",
      presetId: "phiFern",
      seed: 612072,
      x: 1,
      z: 1,
      scale: 1,
    })).toBe(true);
    for (let i = 0; i < 12 && vegetation.stats().plants === 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }

    const expected = createProcPlantInstanceGeometry("fernFrond", procPlantPresets.phiFern!);
    const expectedVertices = expected.getAttribute("position").count;
    const expectedTriangles = (expected.getIndex()?.count ?? 0) / 3;
    let matchingMeshes = 0;
    scene.traverse((child) => {
      if (!(child instanceof THREE.InstancedMesh)) return;
      if (
        child.geometry.getAttribute("position").count === expectedVertices &&
        (child.geometry.getIndex()?.count ?? 0) / 3 === expectedTriangles
      ) {
        matchingMeshes++;
      }
    });

    expect(vegetation.stats().plants).toBeGreaterThan(0);
    expect(matchingMeshes).toBeGreaterThan(0);

    expected.dispose();
    vegetation.dispose();
  });

  it("scatters baked GLB asset entries from applied biome mixes", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-asset-biome-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 1,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-asset-biome-test",
        updatedAt: new Date(0).toISOString(),
        mixesByEcologyBiome: {},
        mixesByTerrainPaint: {
          meadow: {
            version: 1,
            id: "asset-meadow",
            label: "Asset Meadow",
            source: "terrain-paint",
            terrainPaint: "meadow",
            targetTerrainPaint: "meadow",
            seed: 1,
            density: 1,
            diversity: 1,
            targetVerticesPerChunk: 12000,
            entries: [{
              id: "asset-grass-clump",
              label: "Asset Grass Clump",
              source: "asset",
              asset: {
                kind: "glb",
                name: "grass-clump.glb",
                runtimeOnly: false,
                template: {
                  version: 1,
                  vertexCount: 3,
                  positions: [0, 0, 0, 0.2, 0, 0, 0.1, 0.4, 0],
                  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
                  colors: [0.2, 0.7, 0.25, 0.2, 0.7, 0.25, 0.2, 0.7, 0.25],
                  indices: [0, 1, 2],
                },
              },
              weight: 1,
              density: 1,
              scale: 1,
              environment: { light: 0.8, moisture: 0.55, crowding: 0.32, biomeWarmth: 0.62 },
              seed: 2,
              enabled: true,
            }],
          },
        },
      },
    });

    for (let i = 0; i < 12 && vegetation.stats().plants === 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }
    const stats = vegetation.stats();

    expect(stats.plants).toBeGreaterThan(0);
    expect(stats.stemTriangles).toBeGreaterThan(0);

    vegetation.dispose();
  });

  it("scatters biome grass mixes as a dense carpet instead of large clumps", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-grass-carpet-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -24, maxX: 24, minZ: -24, maxZ: 24 },
      densityMultiplier: 1,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-grass-carpet-test",
        updatedAt: new Date(0).toISOString(),
        mixesByEcologyBiome: {},
        mixesByTerrainPaint: {
          meadow: {
            version: 1,
            id: "grass-meadow",
            label: "Grass Meadow",
            source: "terrain-paint",
            terrainPaint: "meadow",
            targetTerrainPaint: "meadow",
            seed: 1,
            density: 1,
            diversity: 1,
            targetVerticesPerChunk: 12000,
            entries: [{
              id: "fur-grass",
              label: "Fur Grass",
              source: "preset",
              presetId: "furGrass",
              weight: 1,
              density: 1,
              scale: 1,
              environment: { light: 0.8, moisture: 0.55, crowding: 0.32, biomeWarmth: 0.62 },
              seed: 2,
              enabled: true,
            }],
          },
        },
      },
    });

    for (let i = 0; i < 20 && vegetation.stats().plants === 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }
    const stats = vegetation.stats();

    expect(stats.plants).toBeGreaterThan(0);
    expect(stats.instances).toBeGreaterThanOrEqual(stats.plants * 20);
    expect(stats.grassInstances).toBeGreaterThan(0);
    expect(stats.grassTriangles).toBeGreaterThan(stats.grassInstances);
    expect(stats.stemTriangles).toBe(0);

    vegetation.dispose();
  });

  it("still scatters a dense grass carpet when no server or custom biome mix is set", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-no-mix-test",
      sampleHeight: () => 1,
      samplePaint: () => "grass",
      bounds: { minX: -24, maxX: 24, minZ: -24, maxZ: 24 },
      densityMultiplier: 1,
    });

    for (let i = 0; i < 20 && vegetation.stats().grassInstances === 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }
    const stats = vegetation.stats();

    expect(stats.grassInstances).toBeGreaterThan(0);
    expect(stats.grassTriangles).toBeGreaterThan(stats.grassInstances);

    vegetation.dispose();
  });

  it("samples grass ecology once per biome region while preserving region boundaries", () => {
    const grassMix = (biome: EcologyBiomeId): TellusBiomeMixDefinition => ({
      version: 1,
      id: `${biome}-grass`,
      label: `${biome} grass`,
      source: "ecology",
      ecologyBiome: biome,
      seed: 1,
      density: 1,
      diversity: 1,
      targetVerticesPerChunk: 12_000,
      entries: [{
        id: `${biome}-fur-grass`,
        label: "Fur Grass",
        source: "preset",
        presetId: "furGrass",
        weight: 1,
        density: 1,
        scale: 1,
        environment: { light: 0.8, moisture: 0.55, crowding: 0.32, biomeWarmth: 0.62 },
        seed: 2,
        enabled: true,
      }],
    });
    const sampledRegions = new Set<string>();
    let ecologySamples = 0;
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-biome-boundary-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      sampleEcology: (x, z, height, paint, seed) => {
        ecologySamples++;
        const region = x < 8 ? "left" : "right";
        sampledRegions.add(region);
        return resolveEcologySample({
          seed,
          x,
          z,
          height,
          terrainPaint: paint,
          biomeCell: {
            cx: region === "left" ? 0 : 1,
            cz: 0,
            biome: region === "left" ? "grassland" : "desert",
            intensity: 1,
          },
        });
      },
      ecologyRegionKey: (x) => x < 8 ? "left" : "right",
      bounds: { minX: 0, maxX: 16, minZ: 0, maxZ: 16 },
      chunkSize: 16,
      maxRing: 0,
      densityMultiplier: 1,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-biome-boundary-test",
        updatedAt: new Date(0).toISOString(),
        mixesByTerrainPaint: {},
        mixesByEcologyBiome: {
          grassland: grassMix("grassland"),
          desert: grassMix("desert"),
        },
      },
    });

    for (let i = 0; i < 20 && vegetation.stats().chunksBuilt === 0; i++) {
      vegetation.update(1, 1, 1, 60, i * 16);
    }

    expect(sampledRegions).toEqual(new Set(["left", "right"]));
    expect(ecologySamples).toBeLessThan(25);

    vegetation.dispose();
  });

  it("keeps procplant placements out of shoreline water", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-waterline-test",
      sampleHeight: () => SEA_LEVEL + 0.1,
      samplePaint: () => "beach",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 0,
    });

    expect(
      vegetation.placeManualPlant({
        id: "manual-waterline-tree",
        presetId: "blueSpruce",
        seed: 99,
        x: 1,
        z: 1,
        scale: 10,
      }),
    ).toBe(true);

    for (let i = 0; i < 8; i++) vegetation.update(0, 0, 1, 60, i * 16);

    expect(vegetation.stats().manualPlants).toBe(1);
    expect(vegetation.stats().plants).toBe(0);

    vegetation.dispose();
  });

  it("keeps the procplant visual ring stable when fps dips", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-low-fps-ring-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -40, maxX: 40, minZ: -40, maxZ: 40 },
      densityMultiplier: 0,
    });

    vegetation.update(0, 0, 1, 60, 0);
    expect(vegetation.stats().chunks).toBe(49);
    expect(vegetation.stats().lod0).toBe(1);
    expect(vegetation.stats().lod1).toBe(24);
    expect(vegetation.stats().lod2).toBe(24);

    vegetation.update(0, 0, 1, 18, 16);
    expect(vegetation.stats().chunks).toBe(49);

    vegetation.dispose();
  });

  it("keeps terrain edits live on a reused plan and replans on view or chunk changes", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
    let mode: "first" | "third" = "first";
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      viewMode: () => mode,
      worldId: "chunked-plan-cache-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -320, maxX: 320, minZ: -320, maxZ: 320 },
      densityMultiplier: 0,
    });

    for (let frame = 0; frame < 180; frame++) vegetation.update(1, 1, 1, 60, frame * 100);
    const settled = vegetation.stats();
    expect(settled.queuedRebuilds).toBe(0);
    camera.rotation.y = 0.01;
    vegetation.notifyRegionsChanged([{ minX: 1, maxX: 2, minZ: 1, maxZ: 2 }]);
    vegetation.update(1, 1, 1, 60, 18_000);
    expect(vegetation.stats().chunksCreated).toBe(settled.chunksCreated);
    expect(vegetation.stats().chunksBuilt).toBe(settled.chunksBuilt + 1);

    mode = "third";
    vegetation.update(1, 1, 1, 60, 18_100);
    expect(scene.getObjectByName("tellus-procplants-4,4")).toBeDefined();
    vegetation.update(17, 1, 1, 60, 18_200);
    expect(scene.getObjectByName("tellus-procplants-5,4")).toBeDefined();
    vegetation.update(17, 1, 1, 60, 27_000);
    expect(scene.getObjectByName("tellus-procplants--4,4")).toBeUndefined();
    vegetation.dispose();
  });

  it("prefetches a bounded cheap porch beyond the first-person sightline", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const vegetation = createProcPlantVegetation({
      scene,
      camera: () => camera,
      worldId: "chunked-sightline-porch-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -160, maxX: 160, minZ: -160, maxZ: 160 },
      densityMultiplier: 0,
    });

    vegetation.update(0, 0, 1, 60, 0);
    const stats = vegetation.stats();
    expect(stats.lod0).toBe(1);
    expect(stats.lod1).toBe(24);
    expect(stats.lod2).toBe(32);
    // Horizon chunks are world-hash sampled at ~7 per ring over 9 rings.
    expect(stats.lod3).toBeGreaterThan(9 * 5);
    expect(stats.lod3).toBeLessThan(9 * 9);
    expect(stats.chunks).toBe(1 + 24 + 32 + stats.lod3);

    vegetation.dispose();
  });

  it("can use full-detail procplants for close Tellus-template islands", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-64-any-id",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -80, maxX: 80, minZ: -80, maxZ: 80 },
      densityMultiplier: 0,
      viewMode: () => "third",
      fullDetailLod: true,
    });

    vegetation.update(0, 0, 1, 60, 0);
    const stats = vegetation.stats();
    expect(stats.chunks).toBe(81);
    expect(stats.lod0).toBe(81);
    expect(stats.lod1).toBe(0);
    expect(stats.lod2).toBe(0);

    vegetation.dispose();
  });

  it("switches detail while stationary and refines in place in both directions", () => {
    let detailed = true;
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-detail-switch",
      sampleHeight: () => 1, samplePaint: () => "meadow",
      maxRing: 2, densityMultiplier: 0, fullDetailLod: () => detailed,
    });
    let now = 0;
    const settle = () => {
      for (let i = 0; i < 60; i++) vegetation.update(0, 0, 1, 60, now += 300);
      return vegetation.stats();
    };
    expect(settle()).toMatchObject({ lod0: 25, chunks: 25 });
    detailed = false;
    expect(settle()).toMatchObject({ lod0: 1, lod1: 24, chunks: 25 });
    detailed = true;
    expect(settle()).toMatchObject({ lod0: 25, lod1: 0, chunks: 25 });
    vegetation.dispose();
  });

  it("uses a wider cheaper procplant field in third person chunked worlds", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-third-person-lod-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -80, maxX: 80, minZ: -80, maxZ: 80 },
      densityMultiplier: 0,
      viewMode: () => "third",
    });

    vegetation.update(0, 0, 1, 60, 0);
    const stats = vegetation.stats();
    expect(stats.chunks).toBe(81);
    expect(stats.lod0).toBe(1);
    expect(stats.lod1).toBe(24);
    expect(stats.lod2).toBe(56);

    vegetation.dispose();
  });

  it("defers procplant chunks until the world visuals are ready", () => {
    let ready = false;
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-deferred-procplants-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -80, maxX: 80, minZ: -80, maxZ: 80 },
      densityMultiplier: 0,
      shouldDeferBuild: () => !ready,
    });

    vegetation.update(0, 0, 1, 60, 0);
    expect(vegetation.stats().chunks).toBe(0);
    expect(vegetation.stats().buildDeferred).toBe(true);

    ready = true;
    vegetation.update(0, 0, 1, 60, 16);
    expect(vegetation.stats().chunks).toBeGreaterThan(0);
    expect(vegetation.stats().buildDeferred).toBe(false);

    vegetation.dispose();
  });

  it("drains procplant terrain rebuild notifications without stale queues", () => {
    const scene = new THREE.Scene();
    const vegetation = createProcPlantVegetation({
      scene,
      worldId: "chunked-stable-rebuild-test",
      sampleHeight: () => 1,
      samplePaint: () => "forest-floor",
      bounds: { minX: -16, maxX: 16, minZ: -16, maxZ: 16 },
      chunkSize: 16,
      maxRing: 0,
      densityMultiplier: 1,
      viewMode: () => "first",
    });

    vegetation.update(0, 0, 1, 60, 0);
    for (let i = 1; i < 80 && vegetation.stats().queuedRebuilds > 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }
    const before = vegetation.stats();
    vegetation.notifyTerrainChanged();
    vegetation.update(0, 0, 1, 60, 500);
    for (let i = 1; i < 80 && vegetation.stats().queuedRebuilds > 0; i++) {
      vegetation.update(0, 0, 1, 60, 500 + i * 16);
    }
    const after = vegetation.stats();

    expect(before.chunks).toBeGreaterThan(0);
    expect(after.chunks).toBe(before.chunks);
    expect(after.queuedRebuilds).toBe(0);
    expect(after.plants).toBeGreaterThan(0);
    expect(after.stemTriangles + after.grassTriangles).toBeGreaterThan(0);

    vegetation.dispose();
  });

  it("reports immediate neighborhood coverage before the distant rebuild queue drains", () => {
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "entry-coverage-test",
      sampleHeight: () => 1,
      samplePaint: () => "forest-floor",
      bounds: { minX: -64, maxX: 64, minZ: -64, maxZ: 64 },
      chunkSize: 16,
      maxRing: 2,
      densityMultiplier: 0,
    });

    for (let i = 0; i < 10 && vegetation.stats().nearChunksBuilt < 5; i++) {
      vegetation.update(0, 0, 1, 60, i * 700);
    }
    const stats = vegetation.stats();

    expect(stats.nearChunks).toBe(9);
    expect(stats.nearChunksBuilt).toBeGreaterThanOrEqual(5);
    expect(stats.centerChunkBuilt).toBe(true);
    expect(stats.queuedRebuilds).toBeGreaterThan(0);

    vegetation.dispose();
  });

  it("refines sparse travel grass after movement stops", () => {
    let moving = true;
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-travel-grass-refinement-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -32, maxX: 32, minZ: -32, maxZ: 32 },
      chunkSize: 16,
      maxRing: 1,
      densityMultiplier: 1,
      shouldPauseBuild: () => moving,
      biomeMixRegistry: {
        version: 1,
        worldId: "chunked-travel-grass-refinement-test",
        updatedAt: new Date(0).toISOString(),
        mixesByEcologyBiome: {},
        mixesByTerrainPaint: {
          meadow: {
            version: 1,
            id: "travel-grass",
            label: "Travel Grass",
            source: "terrain-paint",
            terrainPaint: "meadow",
            targetTerrainPaint: "meadow",
            seed: 1,
            density: 1,
            diversity: 1,
            targetVerticesPerChunk: 12_000,
            entries: [{
              id: "travel-fur-grass",
              label: "Fur Grass",
              source: "preset",
              presetId: "furGrass",
              weight: 1,
              density: 1,
              scale: 1,
              environment: { light: 0.8, moisture: 0.55, crowding: 0.32, biomeWarmth: 0.62 },
              seed: 2,
              enabled: true,
            }],
          },
        },
      },
    });

    vegetation.update(0, 0, 1, 60, 0);
    for (let i = 1; i < 30 && vegetation.stats().queuedRebuilds > 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 150);
    }
    const travel = vegetation.stats();
    expect(travel.queuedRebuilds).toBe(0);
    expect(travel.deferredColdChunks).toBeGreaterThan(0);
    expect(travel.grassInstances).toBeGreaterThan(0);

    moving = false;
    for (let i = 0; i < 30 && vegetation.stats().deferredColdChunks > 0; i++) {
      vegetation.update(0, 0, 1, 60, 5_000 + i * 300);
    }
    const refined = vegetation.stats();
    expect(refined.deferredColdChunks).toBe(0);
    expect(refined.grassInstances).toBeGreaterThan(travel.grassInstances);

    vegetation.dispose();
  });

  it("does not queue every active procplant chunk when crossing a vegetation-cell boundary", () => {
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-cell-crossing-test",
      sampleHeight: () => 1,
      samplePaint: () => "forest-floor",
      bounds: { minX: -120, maxX: 120, minZ: -120, maxZ: 120 },
      densityMultiplier: 0,
      viewMode: () => "first",
    });

    vegetation.update(1, 1, 1, 60, 0);
    for (let i = 1; i < 80 && vegetation.stats().queuedRebuilds > 0; i++) {
      vegetation.update(1, 1, 1, 60, i * 16);
    }
    expect(vegetation.stats().queuedRebuilds).toBe(0);
    const builtBeforeCrossing = vegetation.stats().chunksBuilt;

    vegetation.update(17, 1, 1, 60, 2_000);
    expect(vegetation.stats().queuedRebuilds).toBeGreaterThan(0);
    expect(vegetation.stats().queuedRebuilds).toBeLessThan(vegetation.stats().chunks / 2);
    expect(vegetation.stats().deferredLodChunks).toBeGreaterThan(0);
    expect(vegetation.stats().chunksBuilt).toBe(builtBeforeCrossing + 1);
    expect(vegetation.stats().buildPausedForMotion).toBe(true);

    vegetation.update(17, 1, 1, 60, 2_050);
    expect(vegetation.stats().chunksBuilt).toBe(builtBeforeCrossing + 1);

    vegetation.update(17, 1, 1, 60, 2_150);
    expect(vegetation.stats().chunksBuilt).toBe(builtBeforeCrossing + 2);

    vegetation.dispose();
  });

  it("ignores identical manual procplant snapshots", () => {
    const placement = {
      id: "manual-stable-1",
      presetId: "daylilyFlower",
      seed: 42,
      x: 1,
      z: 1,
      scale: 1,
    };
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-stable-manual-snapshot-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 },
      densityMultiplier: 0,
    });

    vegetation.replaceManualPlants([placement], { persist: false });
    for (let i = 0; i < 80 && (i === 0 || vegetation.stats().queuedRebuilds > 0); i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }
    const chunksBuilt = vegetation.stats().chunksBuilt;

    vegetation.replaceManualPlants([{ ...placement }], { persist: false });
    expect(vegetation.stats().queuedRebuilds).toBe(0);
    expect(vegetation.stats().chunksBuilt).toBe(chunksBuilt);

    vegetation.dispose();
  });

  it("rebuilds only procplant chunks intersecting a changed biome region", () => {
    const vegetation = createProcPlantVegetation({
      scene: new THREE.Scene(),
      worldId: "chunked-targeted-biome-patch-test",
      sampleHeight: () => 1,
      samplePaint: () => "meadow",
      bounds: { minX: -80, maxX: 80, minZ: -80, maxZ: 80 },
      densityMultiplier: 0,
      viewMode: () => "first",
    });
    vegetation.update(0, 0, 1, 60, 0);
    for (let i = 1; i < 80 && vegetation.stats().queuedRebuilds > 0; i++) {
      vegetation.update(0, 0, 1, 60, i * 16);
    }

    vegetation.notifyRegionsChanged([{ minX: 0, maxX: 16, minZ: 0, maxZ: 16 }]);
    expect(vegetation.stats().queuedRebuilds).toBe(1);

    vegetation.dispose();
  });
});
