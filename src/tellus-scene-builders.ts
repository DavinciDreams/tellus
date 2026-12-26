import * as THREE from "three";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { buildProceduralModel, sanitizeProceduralModelUrl } from "./tellus-procedural-assets";
import { textureErrorSince, textureFailedModelUrls } from "./tellus-generation-client";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  color,
  linearDepth,
  mx_worley_noise_float,
  positionWorld,
  reflector,
  screenUV,
  time,
  vec2,
  viewportDepthTexture,
  viewportLinearDepth,
  viewportSharedTexture,
} from "three/tsl";
import type {
  AgentId,
  DistantIslandSpec,
  GeneratedKind,
  GeneratedThing,
  MaterialWithTextureMaps,
  Vec3,
  WaterSettings,
} from "./tellus-types";
import {
  DISTANT_TERRAIN_SEGMENTS,
  DISTANT_TERRAIN_VERTEX_COUNT,
  MOON_SIZE,
  OCEAN_RADIUS,
  POND_CENTER,
  POND_RADIUS,
  SEA_LEVEL,
  SKYBOX_FALLBACK_URLS,
  TERRAIN_SEGMENTS,
  WORLD_RADIUS,
} from "./tellus-constants";
import { clamp, rand } from "./tellus-utils";
import { runtimeConfig } from "./tellus-runtime-config";
import {
  distantIslandGridWorldPoint,
  distantIslandHeight,
  distantIslandSpecs,
  distantIslandWorldPoint,
  distantTerrainPaintAt,
  centralTerrainPaintAt,
  isFreeMovingVehicle,
  pondWaterLevel,
  terrainHeight,
  terrainKind,
  terrainPaintCode,
  terrainVertexColor,
} from "./tellus-terrain";
import { createGltfLoader, gltfObjectCache } from "./tellus-generation-client";
import { proxiedGeneratedModelUrl } from "./tellus-urls-identity";
import { tryLoadVrmObject, VrmObjectRig } from "./tellus-vrm-avatar";
import { createTerrainMaterial, terrainKindCode } from "./tellus-terrain-material";
import { worldThingTargetHeight } from "./tellus-world-object-profile";
import {
  createPondRippleSimulation,
  type PondRippleSimulation,
} from "./tellus-pond-simulation";

const ASSET_BACKED_PROCPLANT_OPAQUE_MODEL_IDS = new Set([
  "3e610d94-51a5-4257-9899-34f5c8eaa0bb",
  "78f6d91e-7382-4760-903c-c1b73b9c38cd",
  "cae23ae2-7392-4ace-baec-cfaf09423ae8",
  "cab852ab-b072-4316-aad0-6e4d5f4507f2",
  "2b64b91a-cc16-4b03-afef-7f09cbf3a0cc",
  "c2c100e2-df7c-4da7-96e3-b4dbe33645d9",
  "73fd0d30-9023-4c85-922c-7e56e6cd10e8",
  "f75adff3-7810-44ac-9c86-e183c19eb616",
  "124d6b49-4d5e-4b05-bc81-848ef6f7377a",
  "80b4a76f-27f4-4ba3-bb63-47c54f5995b9",
]);

const SKYBOX_MODEL_VERTICAL_OFFSETS: Record<string, number> = {
  "/skybox/free_-_skybox_basic_sky.glb": -30,
};

export function createFlowerSpriteTexture(petalColor: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (!context) return new THREE.CanvasTexture(canvas);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.translate(32, 32);
  context.fillStyle = petalColor;
  for (let petal = 0; petal < 5; petal++) {
    context.save();
    context.rotate((petal / 5) * Math.PI * 2);
    context.beginPath();
    context.ellipse(0, -13, 8, 15, 0, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }
  context.fillStyle = "#f4d35e";
  context.beginPath();
  context.arc(0, 0, 7, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = "rgba(41, 69, 28, 0.32)";
  context.lineWidth = 2;
  context.beginPath();
  context.arc(0, 0, 25, 0, Math.PI * 2);
  context.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createFlowerSpriteMaterials(): THREE.SpriteMaterial[] {
  return ["#fff7d6", "#f6adc8", "#d4ddff", "#ffe28a"].map(
    (petalColor) =>
      new THREE.SpriteMaterial({
        map: createFlowerSpriteTexture(petalColor),
        transparent: true,
        depthWrite: false,
        sizeAttenuation: true,
      }),
  );
}

// renderSegments decouples the VISUAL mesh density from the synced 97² sculpt grid: the mesh samples
// terrainHeight()/terrainKind() (base + bilinear sculpt) at any resolution, so a denser mesh means
// smoother slopes and finer paint blending with ZERO protocol/server changes.
export function createTerrainGeometry(renderSegments = TERRAIN_SEGMENTS): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const paintCodes: number[] = [];
  const terrainKindCodes: number[] = [];
  const indices: number[] = [];

  for (let z = 0; z <= renderSegments; z++) {
    const vz = (z / renderSegments - 0.5) * WORLD_RADIUS * 2;
    for (let x = 0; x <= renderSegments; x++) {
      const vx = (x / renderSegments - 0.5) * WORLD_RADIUS * 2;
      const r = Math.hypot(vx, vz);
      const inside = r <= WORLD_RADIUS;
      const edgeScale = inside ? 1 : WORLD_RADIUS / r;
      const px = vx * edgeScale;
      const pz = vz * edgeScale;
      const py = inside ? terrainHeight(px, pz) : -4.5;
      const kind = inside ? terrainKind(px, pz, py) : "rock";
      const color = terrainVertexColor(kind, px, pz, x * 1009 + z * 9176);
      const painted = inside ? centralTerrainPaintAt(px, pz) : null;
      positions.push(px, py, pz);
      colors.push(color.r, color.g, color.b);
      uvs.push(px / (WORLD_RADIUS * 2) + 0.5, pz / (WORLD_RADIUS * 2) + 0.5);
      paintCodes.push(painted ? terrainPaintCode(painted) : 0);
      terrainKindCodes.push(terrainKindCode(kind));
    }
  }

  const row = renderSegments + 1;
  for (let z = 0; z < renderSegments; z++) {
    for (let x = 0; x < renderSegments; x++) {
      const a = z * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("tellusPaintCode", new THREE.Float32BufferAttribute(paintCodes, 1));
  geometry.setAttribute("tellusTerrainKindCode", new THREE.Float32BufferAttribute(terrainKindCodes, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createFloatingRim(): THREE.Mesh {
  const geometry = new THREE.CylinderGeometry(
    WORLD_RADIUS,
    WORLD_RADIUS * 0.82,
    9,
    128,
    1,
    true,
  );
  geometry.translate(0, -6.5, 0);
  const material = new THREE.MeshStandardMaterial({
    color: 0x6a5b48,
    roughness: 0.9,
    metalness: 0,
  });
  return new THREE.Mesh(geometry, material);
}

const DEFAULT_WATER_SETTINGS: WaterSettings = {
  style: "lagoon",
  opacity: 0.72,
  waveStrength: 1,
};

const WATER_STYLE_COLORS: Record<WaterSettings["style"], { deep: number; shallow: number; foam: number }> = {
  clear: { deep: 0x2b8ec4, shallow: 0xa7e7ff, foam: 0xe8fbff },
  lagoon: { deep: 0x0476b7, shallow: 0x7bd7f5, foam: 0xb7f6ff },
  deep: { deep: 0x07356e, shallow: 0x2c83b9, foam: 0x9fdff7 },
  dream: { deep: 0x5b60c8, shallow: 0xf0a7f7, foam: 0xfff1ff },
};

function resolvedWaterSettings(settings?: Partial<WaterSettings>): WaterSettings {
  return {
    style: settings?.style ?? DEFAULT_WATER_SETTINGS.style,
    opacity: clamp(settings?.opacity ?? DEFAULT_WATER_SETTINGS.opacity, 0.25, 0.92),
    waveStrength: clamp(settings?.waveStrength ?? DEFAULT_WATER_SETTINGS.waveStrength, 0, 2),
  };
}

export interface WaterShoreDistanceField {
  texture: THREE.DataTexture;
  origin: THREE.Vector2;
  size: THREE.Vector2;
  texel: THREE.Vector2;
  distanceRange: number;
  resolution: number;
  buildMs: number;
}

export interface WaterShoreDistanceFieldOptions {
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
  isWater: (x: number, z: number) => boolean;
  resolution?: number;
  distanceRange?: number;
}

/**
 * Build a compact signed-distance lookup for the water shader. Positive values are water,
 * negative values are land, and zero follows the sampled coastline. The two-pass chamfer is
 * linear in the texture size and runs once when a world mounts; the shader only performs a few
 * filtered texture reads per pixel afterward.
 */
export function createWaterShoreDistanceField(
  options: WaterShoreDistanceFieldOptions,
): WaterShoreDistanceField {
  const startedAt = performance.now();
  const resolution = Math.round(clamp(options.resolution ?? 192, 32, 384));
  const width = Math.max(1, options.width);
  const depth = Math.max(1, options.depth);
  const count = resolution * resolution;
  const waterMask = new Uint8Array(count);
  const distances = new Float32Array(count);
  distances.fill(Number.POSITIVE_INFINITY);

  const sampleX = (x: number) =>
    options.centerX - width / 2 + ((x + 0.5) / resolution) * width;
  const sampleZ = (z: number) =>
    options.centerZ - depth / 2 + ((z + 0.5) / resolution) * depth;
  for (let z = 0; z < resolution; z++) {
    for (let x = 0; x < resolution; x++) {
      waterMask[z * resolution + x] = options.isWater(sampleX(x), sampleZ(z)) ? 1 : 0;
    }
  }

  const index = (x: number, z: number) => z * resolution + x;
  for (let z = 0; z < resolution; z++) {
    for (let x = 0; x < resolution; x++) {
      const current = waterMask[index(x, z)];
      if (
        (x > 0 && waterMask[index(x - 1, z)] !== current) ||
        (x + 1 < resolution && waterMask[index(x + 1, z)] !== current) ||
        (z > 0 && waterMask[index(x, z - 1)] !== current) ||
        (z + 1 < resolution && waterMask[index(x, z + 1)] !== current)
      ) {
        distances[index(x, z)] = 0;
      }
    }
  }

  const diagonal = Math.SQRT2;
  for (let z = 0; z < resolution; z++) {
    for (let x = 0; x < resolution; x++) {
      const i = index(x, z);
      let distance = distances[i];
      if (x > 0) distance = Math.min(distance, distances[index(x - 1, z)] + 1);
      if (z > 0) distance = Math.min(distance, distances[index(x, z - 1)] + 1);
      if (x > 0 && z > 0) distance = Math.min(distance, distances[index(x - 1, z - 1)] + diagonal);
      if (x + 1 < resolution && z > 0) {
        distance = Math.min(distance, distances[index(x + 1, z - 1)] + diagonal);
      }
      distances[i] = distance;
    }
  }
  for (let z = resolution - 1; z >= 0; z--) {
    for (let x = resolution - 1; x >= 0; x--) {
      const i = index(x, z);
      let distance = distances[i];
      if (x + 1 < resolution) distance = Math.min(distance, distances[index(x + 1, z)] + 1);
      if (z + 1 < resolution) distance = Math.min(distance, distances[index(x, z + 1)] + 1);
      if (x + 1 < resolution && z + 1 < resolution) {
        distance = Math.min(distance, distances[index(x + 1, z + 1)] + diagonal);
      }
      if (x > 0 && z + 1 < resolution) {
        distance = Math.min(distance, distances[index(x - 1, z + 1)] + diagonal);
      }
      distances[i] = distance;
    }
  }

  const distanceRange = Math.max(
    Math.max(width, depth) / resolution,
    options.distanceRange ?? Math.min(96, Math.max(width, depth) * 0.16),
  );
  const worldUnitsPerPixel = Math.max(width, depth) / resolution;
  const encoded = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const distance = Number.isFinite(distances[i]) ? distances[i] * worldUnitsPerPixel : distanceRange;
    const signedDistance = (waterMask[i] ? 1 : -1) * Math.min(distanceRange, distance);
    encoded[i] = Math.round(clamp(0.5 + signedDistance / (distanceRange * 2), 0, 1) * 255);
  }

  const texture = new THREE.DataTexture(encoded, resolution, resolution, THREE.RedFormat);
  texture.name = "tellus-water-shore-distance";
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return {
    texture,
    origin: new THREE.Vector2(options.centerX - width / 2, options.centerZ - depth / 2),
    size: new THREE.Vector2(width, depth),
    texel: new THREE.Vector2(1 / resolution, 1 / resolution),
    distanceRange,
    resolution,
    buildMs: performance.now() - startedAt,
  };
}

export function createFallbackOceanMaterial(
  settings?: Partial<WaterSettings>,
  shoreDistanceField?: WaterShoreDistanceField,
): THREE.ShaderMaterial {
  const water = resolvedWaterSettings(settings);
  const palette = WATER_STYLE_COLORS[water.style];
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uDeepColor: { value: new THREE.Color(palette.deep) },
      uShallowColor: { value: new THREE.Color(palette.shallow) },
      uFoamColor: { value: new THREE.Color(palette.foam) },
      uTintColor: { value: new THREE.Color(palette.deep).lerp(new THREE.Color(palette.shallow), 0.38) },
      uSkyColor: { value: new THREE.Color(0x9cc4ee) },
      uOpacity: { value: water.opacity },
      uWaveStrength: { value: water.waveStrength },
      uPondCalm: { value: 0 },
      uIslandRadius: { value: WORLD_RADIUS },
      uShoreCenter: { value: new THREE.Vector2(0, 0) },
      uShoreDistanceMap: { value: shoreDistanceField?.texture ?? null },
      uHasShoreDistanceMap: { value: shoreDistanceField ? 1 : 0 },
      uShoreMapOrigin: { value: shoreDistanceField?.origin.clone() ?? new THREE.Vector2() },
      uShoreMapSize: { value: shoreDistanceField?.size.clone() ?? new THREE.Vector2(1, 1) },
      uShoreDistanceRange: { value: shoreDistanceField?.distanceRange ?? 1 },
    },
    vertexShader: `
      varying vec2 vWorldXZ;
      varying vec3 vWorldPosition;
      varying vec3 vWorldNormal;

      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldXZ = worldPosition.xz;
        vWorldPosition = worldPosition.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFoamColor;
      uniform vec3 uTintColor;
      uniform vec3 uSkyColor;
      uniform float uOpacity;
      uniform float uWaveStrength;
      uniform float uPondCalm;
      uniform float uIslandRadius;
      uniform vec2 uShoreCenter;
      uniform sampler2D uShoreDistanceMap;
      uniform float uHasShoreDistanceMap;
      uniform vec2 uShoreMapOrigin;
      uniform vec2 uShoreMapSize;
      uniform float uShoreDistanceRange;
      varying vec2 vWorldXZ;
      varying vec3 vWorldPosition;
      varying vec3 vWorldNormal;

      vec2 hash2(vec2 p) {
        p = vec2(
          dot(p, vec2(127.1, 311.7)),
          dot(p, vec2(269.5, 183.3))
        );
        return fract(sin(p) * 43758.5453123);
      }

      float worley(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        float nearest = 1.0;
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 cell = vec2(float(x), float(y));
            vec2 point = hash2(i + cell);
            point = 0.5 + 0.5 * sin(uTime * 0.32 + 6.2831 * point);
            vec2 diff = cell + point - f;
            nearest = min(nearest, dot(diff, diff));
          }
        }
        return 1.0 - smoothstep(0.02, 0.86, sqrt(nearest));
      }

      float sampledShoreDistance(vec2 uv) {
        return (texture2D(uShoreDistanceMap, clamp(uv, 0.0, 1.0)).r * 2.0 - 1.0) *
          uShoreDistanceRange;
      }

      void main() {
        float wave = 0.18 + uWaveStrength * 0.82;
        vec2 waterUV = vWorldXZ;
        float t = uTime * 0.62 * wave;
        vec2 shoreMapUv = (waterUV - uShoreMapOrigin) / uShoreMapSize;
        float insideShoreMap = step(0.0, shoreMapUv.x) * step(shoreMapUv.x, 1.0) *
          step(0.0, shoreMapUv.y) * step(shoreMapUv.y, 1.0);
        float mappedShoreDistance = sampledShoreDistance(shoreMapUv);
        float mappedWeight = uHasShoreDistanceMap * insideShoreMap;
        float contourInfluence = mappedWeight *
          (1.0 - smoothstep(10.0, 72.0, max(0.0, mappedShoreDistance)));
        vec2 flow = vec2(t, -t * 0.73);
        // Layered, crossing directional waves keep the ocean in motion without adding another
        // texture or render pass. The broad domain warp is inspired by the analytic spectrum in
        // https://github.com/achrefelouafi/WaterThreeJS, but tuned for Tellus's lightweight water.
        float directionalA = sin(dot(waterUV, vec2(0.052, 0.031)) + t * 1.35);
        float directionalB = cos(dot(waterUV, vec2(-0.024, 0.061)) - t * 0.92);
        float whorlCoordinate = mix(
          length(waterUV - uShoreCenter),
          mappedShoreDistance,
          contourInfluence
        );
        float whorl = sin(whorlCoordinate * 0.027 - t * 0.7 + directionalA * 1.2);
        vec2 whorlOffset = vec2(
          directionalB + whorl * 0.62,
          directionalA - whorl * 0.48
        ) * (0.16 + wave * 0.09) * (1.0 - uPondCalm * 0.88);
        vec2 movingUV = waterUV + whorlOffset;
        float waterLayer0 = worley(movingUV * (1.12 + wave * 0.24) + flow);
        float waterLayer1 = worley(movingUV * (0.58 + wave * 0.14) - flow * 0.62);
        float surface = clamp(pow(waterLayer0 * waterLayer1, 0.54) * 1.18, 0.0, 1.0);
        float rippleScale = 0.11 + wave * 0.06;
        // Cheaper ripple normal: finite-difference only the PRIMARY octave (waterLayer0) instead of
        // recomputing the full two-octave surface at both offsets. Drops these 4 worley calls to 2 --
        // worley is ~9 cells x several sin each, the dominant per-pixel cost of horizon-filling water.
        // The perturbation normal is visually near-identical; the second octave barely moves the gradient.
        float rippleX = worley((movingUV + vec2(rippleScale, 0.0)) * (1.12 + wave * 0.24) + flow);
        float rippleZ = worley((movingUV + vec2(0.0, rippleScale)) * (1.12 + wave * 0.24) + flow);
        vec3 rippleNormal = normalize(vec3(
          (waterLayer0 - rippleX) * (2.6 + wave),
          0.28,
          (waterLayer0 - rippleZ) * (2.6 + wave)
        ));
        surface = pow(surface, 0.78);
        vec3 viewDir = normalize(cameraPosition - vWorldPosition);
        float facing = clamp(dot(viewDir, rippleNormal), 0.0, 1.0);
        float fresnel = mix(0.22, 1.0, pow(1.0 - facing, 3.0));
        float horizon = smoothstep(0.16, 0.72, fresnel);
        float glintCells = worley(waterUV * (3.2 + wave * 0.9) + vec2(-t * 0.42, t * 0.33));
        float glint = smoothstep(0.58, 0.96, glintCells * surface + horizon * 0.45);
        float islandDistance = length(waterUV - uShoreCenter);
        float shoreIrregularity = worley((waterUV - uShoreCenter) * 0.052 + vec2(t * 0.04, -t * 0.03));
        float radialShoreDistance = islandDistance - uIslandRadius + (shoreIrregularity - 0.5) * 5.2;
        float shoreDistance = mix(radialShoreDistance, mappedShoreDistance, mappedWeight);
        // A supplied distance field is authoritative: outside its sampled domain there is no invented
        // circular coast. This makes foam/wave fronts follow coves, islands, lakes, and channels.
        float shoreDomain = mix(1.0, insideShoreMap, uHasShoreDistanceMap);
        float shoreBand = smoothstep(-1.2, 1.2, shoreDistance) *
          (1.0 - smoothstep(8.0, 18.0, shoreDistance)) * shoreDomain;
        float shoreTravel = fract(shoreDistance * 0.22 - uTime * (0.62 + wave * 0.16));
        float shoreLine = 1.0 - smoothstep(0.0, 0.2, abs(shoreTravel - 0.48));
        float shoreLine2 = 1.0 - smoothstep(0.0, 0.16, abs(fract(shoreDistance * 0.16 - uTime * 0.38) - 0.52));
        float shoreNoise = worley((waterUV - uShoreCenter) * 0.22 + vec2(t * 0.18, -t * 0.12));
        float shoreFoam = shoreBand * max(shoreLine, shoreLine2 * 0.55) * mix(0.68, 1.0, shoreNoise);
        vec3 lagoonBase = mix(uDeepColor, uShallowColor, 0.56);
        vec3 rippleTint = mix(lagoonBase, uFoamColor, 0.42);
        float surfaceMix = mix(
          0.24 + surface * 0.58 + glint * 0.14,
          0.06 + surface * 0.18 + glint * 0.04,
          uPondCalm
        );
        vec3 water = mix(lagoonBase, rippleTint, clamp(surfaceMix, 0.0, 1.0));
        float foam = smoothstep(0.62, 1.0, surface) * mix(0.1, 0.025, uPondCalm) * wave;
        water = mix(water, uFoamColor, clamp(foam + shoreFoam * 0.95, 0.0, 0.92));
        water = mix(water, vec3(1.0, 1.0, 1.0), clamp(shoreFoam * 0.62, 0.0, 0.72));
        // A continuous analytic sky response supplies reflection without a second scene render.
        // Broad cloud-like bands follow the existing wave field, so the surface stays lively while
        // avoiding both the planar reflector seam and a costly environment capture.
        vec3 skyReflection = mix(
          uSkyColor * 0.72,
          mix(uSkyColor, uFoamColor, 0.48),
          horizon
        );
        float broadCloud = smoothstep(
          0.38,
          0.92,
          0.5 + directionalA * 0.32 + directionalB * 0.18
        );
        skyReflection = mix(skyReflection, uFoamColor, broadCloud * 0.32 + glint * 0.28);
        float skyVariation = 0.5 + 0.5 * directionalB;
        skyReflection *= mix(0.9, 1.08, skyVariation);
        float reflectionMix =
          fresnel * mix(0.46, 0.28, uPondCalm) +
          glint * mix(0.18, 0.06, uPondCalm);
        water = mix(
          water,
          skyReflection,
          clamp(reflectionMix, 0.0, mix(0.58, 0.38, uPondCalm))
        );
        water = mix(water, uTintColor, 0.025);
        water = mix(water, uShallowColor, 0.14);
        float horizonHaze = smoothstep(uIslandRadius * 1.25, uIslandRadius * 2.65, islandDistance);
        water = mix(water, mix(uDeepColor, uShallowColor, 0.42), horizonHaze * 0.32);
        float alpha = clamp(
          uOpacity * (0.46 + surface * mix(0.1, 0.045, uPondCalm)) +
            fresnel * 0.14 +
            glint * 0.03 +
            shoreFoam * 0.28 +
            horizonHaze * 0.18,
          0.18,
          min(uOpacity, 0.72)
        );
        gl_FragColor = vec4(water, alpha);
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  material.userData.tellusWaterShader = true;
  material.userData.tellusWaterShaderVariant = shoreDistanceField
    ? "webgl-contour-shore-distance"
    : "webgl-irregular-white-shore-haze";
  return material;
}

function createOceanReflectionLayer(
  geometry: THREE.BufferGeometry,
  settings?: Partial<WaterSettings>,
  motionStrength = 1,
  textureSize = 512,
  captureHz = 20,
): Reflector {
  const water = resolvedWaterSettings(settings);
  const palette = WATER_STYLE_COLORS[water.style];
  const tint = new THREE.Color(palette.shallow).lerp(new THREE.Color(0xffffff), 0.34);
  const opacity = clamp(0.36 + water.opacity * 0.3, 0.46, 0.68);
  const shader = {
    name: "TellusOceanReflectionShader",
    uniforms: {
      color: { value: null },
      tDiffuse: { value: null },
      textureMatrix: { value: null },
      opacity: { value: opacity },
      time: { value: 0 },
      motionStrength: { value: motionStrength },
    },
    vertexShader: /* glsl */`
      uniform mat4 textureMatrix;
      varying vec4 vUv;
      varying vec3 vWorldPosition;

      #include <common>
      #include <logdepthbuf_pars_vertex>

      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        vUv = textureMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 color;
      uniform sampler2D tDiffuse;
      uniform float opacity;
      uniform float time;
      uniform float motionStrength;
      varying vec4 vUv;
      varying vec3 vWorldPosition;

      #include <logdepthbuf_pars_fragment>

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
      }

      void main() {
        #include <logdepthbuf_fragment>
        float waveA = sin(dot(vWorldPosition.xz, vec2(0.041, 0.023)) + time * 0.82);
        float waveB = cos(dot(vWorldPosition.xz, vec2(-0.018, 0.047)) - time * 0.61);
        float whorl = sin(length(vWorldPosition.xz) * 0.018 - time * 0.44 + waveA);
        vec2 distortion = vec2(waveB + whorl * 0.55, waveA - whorl * 0.42)
          * 0.0018 * motionStrength;
        float projectionW = max(abs(vUv.w), 0.0001);
        vec2 projectedUv = vUv.xy / projectionW + distortion;
        vec2 safeUv = clamp(projectedUv, 0.001, 0.999);
        vec4 reflected = texture2D(tDiffuse, safeUv);
        float projectionValid = step(0.0001, vUv.w);
        float edgeFade =
          smoothstep(0.02, 0.22, projectedUv.x) *
          smoothstep(0.02, 0.22, projectedUv.y) *
          smoothstep(0.02, 0.22, 1.0 - projectedUv.x) *
          smoothstep(0.02, 0.22, 1.0 - projectedUv.y);
        float rippleBreakup =
          noise(vWorldPosition.xz * 0.065 + vec2(time * 0.025, -time * 0.018)) * 0.55 +
          noise(vWorldPosition.xz * 0.19 + vec2(-time * 0.042, time * 0.031) + 17.0) * 0.45;
        float reflectionMask = smoothstep(0.08, 0.92, reflected.a) *
          mix(0.82, 1.0, rippleBreakup) * projectionValid * edgeFade;
        vec3 softened = mix(reflected.rgb, color, 0.08);
        gl_FragColor = vec4(softened, opacity * reflectionMask);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  };
  const reflection = new Reflector(geometry, {
    clipBias: 0.006,
    // 512² (was 1024²): the reflection is heavily softened (mixed 0.08 toward the water color and
    // broken up by ripple noise), so the resolution drop is invisible while quartering this extra
    // full-scene render pass's pixel cost — a real GPU-fill-rate saving on water-heavy views.
    textureWidth: textureSize,
    textureHeight: textureSize,
    color: tint,
    shader,
    multisample: 0,
  });
  reflection.name = "tellus-ocean-reflection";
  const reflectionState = {
    captures: 0,
    skipped: 0,
    lastCaptureMs: Number.NEGATIVE_INFINITY,
    minIntervalMs: 1000 / captureHz,
  };
  const renderReflection = reflection.onBeforeRender;
  reflection.onBeforeRender = function (...args) {
    const now = performance.now();
    if (reflection.material instanceof THREE.ShaderMaterial) {
      reflection.material.uniforms.time.value = now * 0.001;
    }
    if (now - reflectionState.lastCaptureMs < reflectionState.minIntervalMs) {
      reflectionState.skipped++;
      return;
    }
    reflectionState.lastCaptureMs = now;
    reflectionState.captures++;
    renderReflection.apply(this, args);
  };
  reflection.userData.tellusReflectionState = reflectionState;
  reflection.userData.setReflectionRate = (hz: number) => {
    reflection.visible = hz > 0;
    reflectionState.minIntervalMs = hz ? 1000 / Math.min(captureHz, hz) : Infinity;
  };
  reflection.userData.disposeReflector = () => reflection.getRenderTarget().dispose();
  reflection.position.z = 0.018;
  reflection.renderOrder = -3;
  reflection.frustumCulled = false;
  if (reflection.material instanceof THREE.ShaderMaterial) {
    reflection.material.transparent = true;
    reflection.material.depthWrite = false;
    reflection.material.depthTest = true;
    reflection.material.userData.tellusReflectionLayer = true;
  }
  return reflection;
}

export function createOceanSurface(
  useBackdropWater: boolean,
  settings?: Partial<WaterSettings>,
  options: {
    mode?: "ocean" | "lake";
    width?: number;
    depth?: number;
    shoreDistanceField?: WaterShoreDistanceField;
  } = {},
): THREE.Mesh {
  const mode = options.mode ?? "ocean";
  const geometry = mode === "lake"
    ? new THREE.PlaneGeometry(options.width ?? OCEAN_RADIUS * 2, options.depth ?? OCEAN_RADIUS * 2)
    : new THREE.CircleGeometry(OCEAN_RADIUS, 192);
  const material = useBackdropWater
    ? createBackdropWaterMaterial(settings)
    : createFallbackOceanMaterial(settings, options.shoreDistanceField);
  const ocean = new THREE.Mesh(geometry, material);
  ocean.name = mode === "lake" ? "tellus-inland-water-plane" : "tellus-surrounding-ocean";
  ocean.userData.tellusWaterSurfaceMode = mode;
  ocean.userData.tellusShoreDistanceField = options.shoreDistanceField;
  ocean.userData.disposeWaterShoreDistanceField = () => options.shoreDistanceField?.texture.dispose();
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = SEA_LEVEL;
  ocean.renderOrder = -4;
  if (mode === "lake" && material instanceof THREE.ShaderMaterial && material.uniforms.uPondCalm) {
    material.uniforms.uPondCalm.value = 1;
  }
  if (!useBackdropWater) {
    ocean.add(createOceanReflectionLayer(geometry.clone(), settings, mode === "lake" ? 0.22 : 1));
  } else {
    const reflectorTarget = material.userData.tellusReflectorTarget;
    if (reflectorTarget instanceof THREE.Object3D) {
      ocean.add(reflectorTarget);
    }
  }
  return ocean;
}

export function createDistantIslandTerrainGeometry(
  spec: DistantIslandSpec,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const paintCodes: number[] = [];
  const terrainKindCodes: number[] = [];
  const indices: number[] = [];

  for (let zIndex = 0; zIndex <= DISTANT_TERRAIN_SEGMENTS; zIndex++) {
    for (let xIndex = 0; xIndex <= DISTANT_TERRAIN_SEGMENTS; xIndex++) {
      const point = distantIslandGridWorldPoint(spec, xIndex, zIndex);
      const y = distantIslandHeight(spec, point.x, point.z) - SEA_LEVEL;
      positions.push(point.localX, y, point.localZ);
      uvs.push(point.x / (WORLD_RADIUS * 2) + 0.5, point.z / (WORLD_RADIUS * 2) + 0.5);
      const painted = distantTerrainPaintAt(spec, point.x, point.z);
      paintCodes.push(painted ? terrainPaintCode(painted) : 0);
      terrainKindCodes.push(terrainKindCode(painted ?? "meadow"));
      const color = painted
        ? terrainVertexColor(
            painted,
            point.x,
            point.z,
            spec.seed + xIndex * 41 + zIndex * 83,
          )
        : new THREE.Color(0x5a9735).lerp(
            new THREE.Color(0x7a6a4a),
            clamp(point.localRadius * 0.42, 0, 0.42),
          );
      if (!painted) {
        const noise = 0.9 + rand(spec.seed + xIndex * 41 + zIndex * 83) * 0.14;
        color.multiplyScalar(noise);
      }
      colors.push(color.r, color.g, color.b);
    }
  }

  const row = DISTANT_TERRAIN_VERTEX_COUNT;
  for (let z = 0; z < DISTANT_TERRAIN_SEGMENTS; z++) {
    for (let x = 0; x < DISTANT_TERRAIN_SEGMENTS; x++) {
      const a = z * row + x;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      const aPoint = distantIslandGridWorldPoint(spec, x, z);
      const bPoint = distantIslandGridWorldPoint(spec, x + 1, z);
      const cPoint = distantIslandGridWorldPoint(spec, x, z + 1);
      const dPoint = distantIslandGridWorldPoint(spec, x + 1, z + 1);
      if (
        Math.max(
          aPoint.localRadius,
          bPoint.localRadius,
          cPoint.localRadius,
          dPoint.localRadius,
        ) > 1
      ) {
        continue;
      }
      indices.push(a, c, b, b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("tellusPaintCode", new THREE.Float32BufferAttribute(paintCodes, 1));
  geometry.setAttribute("tellusTerrainKindCode", new THREE.Float32BufferAttribute(terrainKindCodes, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function createDistantIsland(
  spec: DistantIslandSpec,
  useWebGPU = false,
): THREE.Group {
  const group = new THREE.Group();
  group.name = `tellus-distant-island-${spec.seed}`;
  group.position.set(spec.x, SEA_LEVEL - 0.02, spec.z);

  const islandColor = new THREE.Color(0x4f8b2e).lerp(
    new THREE.Color(0x243d35),
    rand(spec.seed + 4) * 0.45,
  );
  const island = new THREE.Mesh(
    new THREE.CylinderGeometry(
      spec.topRadius,
      spec.bottomRadius,
      spec.height,
      18,
      1,
    ),
    new THREE.MeshStandardMaterial({
      color: islandColor,
      roughness: 0.94,
      metalness: 0,
    }),
  );
  island.position.y = spec.height * 0.42;
  island.scale.z = spec.scaleZ;
  island.rotation.y = spec.rotationY;
  group.add(island);

  const topTerrain = new THREE.Mesh(
    createDistantIslandTerrainGeometry(spec),
    createTerrainMaterial(useWebGPU, { roughness: 0.9 }),
  );
  topTerrain.name = `tellus-distant-terrain-${spec.seed}`;
  topTerrain.rotation.y = spec.rotationY;
  topTerrain.receiveShadow = true;
  group.add(topTerrain);

  const hillCount = 2 + Math.floor(rand(spec.seed + 7) * (spec.size > 1.5 ? 5 : 3));
  const hillMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color(0x5d8f42).lerp(
      new THREE.Color(0x7a6a4a),
      rand(spec.seed + 11) * 0.28,
    ),
    roughness: 0.92,
    metalness: 0,
  });
  for (let i = 0; i < hillCount; i++) {
    const localAngle = rand(spec.seed + i * 19) * Math.PI * 2;
    const localRadius = (1.2 + rand(spec.seed + i * 23) * 5.2) * spec.size;
    const localX = Math.cos(localAngle) * localRadius;
    const localZ = Math.sin(localAngle) * localRadius * spec.scaleZ;
    const world = distantIslandWorldPoint(spec, localX, localZ);
    const surfaceY = distantIslandHeight(spec, world.x, world.z) - SEA_LEVEL;
    const hillRadius = (1.9 + rand(spec.seed + i * 13) * 3.6) *
      (0.7 + spec.size * 0.2);
    const hillHeight = (0.55 + rand(spec.seed + i * 17) * 1.5) *
      (0.8 + spec.size * 0.22);
    const hill = new THREE.Mesh(
      new THREE.SphereGeometry(1, 18, 10),
      hillMaterial.clone(),
    );
    hill.position.set(localX, surfaceY + hillHeight * 0.28, localZ);
    hill.scale.set(hillRadius, hillHeight, hillRadius * (0.72 + spec.scaleZ * 0.24));
    hill.rotation.y = rand(spec.seed + i * 29) * Math.PI;
    group.add(hill);
  }
  return group;
}

export function createDistantArchipelago(useWebGPU = false): THREE.Group {
  const group = new THREE.Group();
  group.name = "tellus-distant-archipelago";
  for (const spec of distantIslandSpecs) {
    group.add(createDistantIsland(spec, useWebGPU));
  }
  return group;
}

// A tiny procedural equirect environment map. PBR (MeshStandard) materials from GLB assets look
// muddy/"dirty" without an environment to reflect — metallic surfaces especially render near-black
// under pure analytic lights. This 64x32 sky-horizon-ground gradient gives them believable ambient
// reflections on both renderers (WebGPU PMREMs it internally; WebGL converts equirect on upload).
// Brightness is driven per-frame via scene.environmentIntensity (day/night curve).
export function createEnvironmentTexture(): THREE.DataTexture {
  const width = 64;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  const zenith = new THREE.Color(0x6d9fe0);
  const sky = new THREE.Color(0x9cc4ee);
  const horizon = new THREE.Color(0xfdeed2);
  const ground = new THREE.Color(0x57663f);
  const soil = new THREE.Color(0x3a4530);
  const c = new THREE.Color();
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1); // 0 = top of the sphere
    if (t < 0.5) {
      const k = t / 0.5;
      c.copy(zenith).lerp(sky, Math.min(1, k * 1.4)).lerp(horizon, k ** 3);
    } else {
      const k = (t - 0.5) / 0.5;
      c.copy(horizon).lerp(ground, Math.min(1, k * 1.8)).lerp(soil, k * k);
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      data[o] = Math.round(c.r * 255);
      data[o + 1] = Math.round(c.g * 255);
      data[o + 2] = Math.round(c.b * 255);
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, width, height);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createSkyDome(radius = 320): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(radius, 48, 24);
  const material = new THREE.MeshBasicMaterial({
    color: 0xa9c8f2,
    side: THREE.BackSide,
  });
  return new THREE.Mesh(geometry, material);
}

export function createMoonHorizonOccluderTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d");
  if (!context) return new THREE.CanvasTexture(canvas);
  context.clearRect(0, 0, canvas.width, canvas.height);

  const verticalFade = context.createLinearGradient(0, 0, 0, canvas.height);
  verticalFade.addColorStop(0, "rgba(255, 255, 255, 0)");
  verticalFade.addColorStop(0.2, "rgba(255, 255, 255, 0.28)");
  verticalFade.addColorStop(0.44, "rgba(255, 255, 255, 0.82)");
  verticalFade.addColorStop(1, "rgba(255, 255, 255, 1)");
  context.fillStyle = verticalFade;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const edgeFade = context.createLinearGradient(0, 0, canvas.width, 0);
  edgeFade.addColorStop(0, "rgba(0, 0, 0, 0)");
  edgeFade.addColorStop(0.2, "rgba(0, 0, 0, 1)");
  edgeFade.addColorStop(0.8, "rgba(0, 0, 0, 1)");
  edgeFade.addColorStop(1, "rgba(0, 0, 0, 0)");
  context.globalCompositeOperation = "destination-in";
  context.fillStyle = edgeFade;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = "source-over";

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createMoonCloudVeil(): {
  group: THREE.Group;
  materials: THREE.MeshBasicMaterial[];
} {
  const group = new THREE.Group();
  group.name = "tellus-moon-cloud-veil";
  group.renderOrder = -70;
  group.visible = false;
  const materials: THREE.MeshBasicMaterial[] = [];
  const material = new THREE.MeshBasicMaterial({
    map: createMoonHorizonOccluderTexture(),
    color: 0x3a2376,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const cloud = new THREE.Mesh(
    new THREE.PlaneGeometry(MOON_SIZE * 5.2, MOON_SIZE * 1.45),
    material,
  );
  cloud.renderOrder = -70;
  cloud.position.y = -MOON_SIZE * 0.26;
  cloud.position.z = 0.08;
  materials.push(material);
  group.add(cloud);
  return { group, materials };
}

export function createAnimatedWaterMaterial(settings?: Partial<WaterSettings>): MeshBasicNodeMaterial {
  const water = resolvedWaterSettings(settings);
  const palette = WATER_STYLE_COLORS[water.style];
  const wave = 0.18 + water.waveStrength * 0.82;
  const t = time.mul(0.62 * wave);
  const waterUV = positionWorld.xzy;
  const broadFlow = mx_worley_noise_float(waterUV.mul(0.26 + wave * 0.1).add(t.mul(0.52)));
  const waveCells = mx_worley_noise_float(
    waterUV.mul(0.95 + wave * 0.4).add(broadFlow.mul(0.28 + wave * 0.1)).add(t),
  );
  const surfaceIntensity = waveCells.mul(broadFlow).mul(0.86 + wave * 0.32);
  const waterColor = surfaceIntensity.mix(color(palette.deep), color(palette.shallow));
  const illuminatedColor = waterColor.add(
    color(palette.foam).mul(surfaceIntensity.mul(0.12 * wave)),
  );
  const material = new MeshBasicNodeMaterial();
  material.colorNode = illuminatedColor;
  material.transparent = true;
  material.opacity = water.opacity;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  return material;
}

export function createBackdropWaterMaterial(settings?: Partial<WaterSettings>): MeshBasicNodeMaterial {
  const water = resolvedWaterSettings(settings);
  const palette = WATER_STYLE_COLORS[water.style];
  const wave = 0.18 + water.waveStrength * 0.82;
  const t = time.mul(0.62 * wave);
  const waterUV = positionWorld.xzy;
  const broadFlow = mx_worley_noise_float(waterUV.mul(0.26 + wave * 0.1).add(t.mul(0.52)));
  const waveCells = mx_worley_noise_float(
    waterUV.mul(0.95 + wave * 0.4).add(broadFlow.mul(0.28 + wave * 0.1)).add(t),
  );
  const surfaceIntensity = waveCells.mul(broadFlow).mul(0.86 + wave * 0.32);
  const tropicalShallow = color(palette.shallow).mul(0.58).add(color(0x66f4ee).mul(0.42));
  const reflectiveSky = color(0xb8e6ff);
  const waterColor = surfaceIntensity.mix(color(palette.deep), tropicalShallow);
  const illuminatedColor = waterColor.add(
    color(palette.foam).mul(surfaceIntensity.mul(0.16 * wave)),
  );

  const depth = linearDepth();
  const depthWater = viewportLinearDepth.sub(depth);
  const depthEffect = depthWater.remapClamp(-0.002, 0.045);
  const refractionUV = screenUV.add(
    vec2(
      broadFlow.sub(0.5).mul(0.0035),
      surfaceIntensity.sub(0.5).mul(0.03 + wave * 0.025),
    ),
  );
  const depthTestForRefraction = linearDepth(
    viewportDepthTexture(refractionUV),
  ).sub(depth);
  const depthRefraction = depthTestForRefraction.remapClamp(0, 0.1);
  const finalUV = depthTestForRefraction.lessThan(0).select(screenUV, refractionUV);
  const viewportTexture = viewportSharedTexture(finalUV);
  const shallowGlow = depthEffect.oneMinus().mul(0.42).add(surfaceIntensity.mul(0.16));
  const cyanRefraction = shallowGlow.clamp(0, 0.62).mix(viewportTexture, tropicalShallow);
  const refractedScene = surfaceIntensity
    .mul(0.16)
    .add(depthEffect.oneMinus().mul(0.12))
    .clamp(0, 0.32)
    .mix(cyanRefraction, reflectiveSky);
  const tintedRefraction = depthRefraction.mix(
    depthEffect.oneMinus().mul(0.36).clamp(0, 0.36).mix(illuminatedColor, tropicalShallow),
    refractedScene.mul(0.66).add(illuminatedColor.mul(0.34)),
  );
  const reflectionSampler = reflector();
  reflectionSampler.uvNode = (reflectionSampler.uvNode ?? screenUV).add(
    vec2(
      broadFlow.sub(0.5).mul(0.0025),
      surfaceIntensity.sub(0.5).mul(0.006 + wave * 0.004),
    ),
  );
  reflectionSampler.reflector.resolutionScale = 0.72;
  const reflectionState = {
    captures: 0,
    skipped: 0,
    lastCaptureMs: Number.NEGATIVE_INFINITY,
    minIntervalMs: 1000 / 20, // 20 Hz (was 30): softened reflection needs no per-frame update
  };
  const updateReflection = reflectionSampler.reflector.updateBefore.bind(reflectionSampler.reflector);
  reflectionSampler.reflector.updateBefore = (frame) => {
    const now = performance.now();
    if (now - reflectionState.lastCaptureMs < reflectionState.minIntervalMs) {
      reflectionState.skipped++;
      return;
    }
    reflectionState.lastCaptureMs = now;
    reflectionState.captures++;
    return updateReflection(frame);
  };
  reflectionSampler.target.userData.tellusReflectionState = reflectionState;
  const reflectionStrength = surfaceIntensity
    .mul(0.18)
    .add(depthEffect.oneMinus().mul(0.42))
    .clamp(0.22, 0.72);
  const reflectiveWater = reflectionStrength.mix(
    tintedRefraction,
    reflectionSampler.rgb.mul(0.96).add(reflectiveSky.mul(0.04)),
  );

  const material = new MeshBasicNodeMaterial();
  material.colorNode = surfaceIntensity.mul(0.12).clamp(0, 0.18).mix(illuminatedColor, reflectiveSky);
  material.backdropNode = depthEffect.mix(
    viewportSharedTexture(),
    reflectiveWater,
  );
  material.backdropAlphaNode = depthEffect
    .oneMinus()
    .mul(0.42)
    .add(surfaceIntensity.mul(0.18))
    .clamp(0.24, 0.68);
  material.transparent = true;
  material.opacity = clamp(water.opacity + 0.08, 0.36, 0.88);
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  material.userData.tellusReflectorTarget = reflectionSampler.target;
  // Remove the reflection node from the render graph when disabled. Throttling
  // alone would leave the last captured frame frozen on the water.
  const withReflection = material.backdropNode;
  const withoutReflection = depthEffect.mix(viewportSharedTexture(), tintedRefraction);
  reflectionSampler.target.userData.setReflectionRate = (hz: number) => {
    reflectionState.minIntervalMs = hz ? 1000 / hz : Infinity;
    const backdrop = hz ? withReflection : withoutReflection;
    if (material.backdropNode !== backdrop) {
      material.backdropNode = backdrop;
      material.needsUpdate = true;
    }
  };
  return material;
}

export function disposeMaterial(material: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(material)) {
    for (const item of material) item.dispose();
    return;
  }
  material.dispose();
}

export function disposeObject(object: THREE.Object3D): void {
  // A placed VRM thing owns a VRM rig (its own mixer + skinned scene buffers, never shared) — dispose
  // it so the rig stops + frees GPU resources.
  const vrmRig = object.userData?.vrmObjectRig as { dispose?: () => void } | undefined;
  if (vrmRig?.dispose) {
    vrmRig.dispose();
    return;
  }
  // Legacy generated objects may still carry disposal hooks; honor them before walking buffers.
  const disposeMirror = object.userData?.disposeMirror as (() => void) | undefined;
  if (disposeMirror) disposeMirror();
  const disposePondSimulation = object.userData?.disposePondSimulation as (() => void) | undefined;
  if (disposePondSimulation) disposePondSimulation();
  const disposeWaterShoreDistanceField = object.userData?.disposeWaterShoreDistanceField as
    | (() => void)
    | undefined;
  disposeWaterShoreDistanceField?.();
  const hasSharedBuffers = Boolean(object.userData?.sharedGltf || object.userData?.sharedProcedural);
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (hasSharedBuffers && (child.userData?.sharedGltf || child.userData?.sharedProcedural)) return;
    const disposeReflector = child.userData?.disposeReflector as (() => void) | undefined;
    disposeReflector?.();
    child.geometry.dispose();
    disposeMaterial(child.material);
  });
}

// Skinned (animated) glTF models — especially meshopt/gltfpack "game-optimized" store exports —
// carry bind-pose geometry whose raw bounding box says nothing about the rendered size: the real
// dimensions live in the skeleton's node transforms / inverse bind matrices, and quantization
// leaves the raw POSITION box millimeter-tiny. Plain Box3.setFromObject measures that raw box, so
// fitting a store animal scaled it up 10^4-10^7x and then "grounding" sank it hundreds of meters
// (placed Baby Wolf/Fox never rendered). Measure skinning-aware instead: refresh world + bone
// matrices, then use three's precise per-vertex path (SkinnedMesh.getVertexPosition applies bone
// transforms). The per-vertex walk only runs for models that actually contain skinned meshes.
export function measureModelBounds(model: THREE.Object3D): THREE.Box3 {
  model.updateMatrixWorld(true);
  let skinned = false;
  model.traverse((child) => {
    const skinnedMesh = child as THREE.SkinnedMesh;
    if (skinnedMesh.isSkinnedMesh) {
      skinned = true;
      skinnedMesh.skeleton.update(); // boneMatrices are all-zero until the first render
    }
  });
  return new THREE.Box3().setFromObject(model, skinned);
}

export interface FittedModelDimensions {
  width: number;
  height: number;
  depth: number;
}

/**
 * Stable fitted dimensions captured before animation starts. The returned values include later
 * resizing of the placement root, but remain independent of the current animation pose and yaw.
 */
export function fittedModelDimensions(model: THREE.Object3D): FittedModelDimensions | null {
  const stored = model.userData.tellusFittedDimensions as Partial<FittedModelDimensions> | undefined;
  if (
    !stored ||
    typeof stored.width !== "number" ||
    typeof stored.height !== "number" ||
    typeof stored.depth !== "number" ||
    !Number.isFinite(stored.width) ||
    !Number.isFinite(stored.height) ||
    !Number.isFinite(stored.depth)
  ) {
    return null;
  }
  return {
    width: Math.abs(stored.width * model.scale.x),
    height: Math.abs(stored.height * model.scale.y),
    depth: Math.abs(stored.depth * model.scale.z),
  };
}

export function fitModelToHeight(
  model: THREE.Object3D,
  targetHeight: number,
  bounds = measureModelBounds(model),
): THREE.Object3D {
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const scale = size.y > 0 ? targetHeight / size.y : 1;

  // Keep authored/model-space correction separate from the world transform. Downloaded GLBs often
  // have an origin far from their visible feet. Applying both corrections to `model.position` made the
  // subsequent world placement overwrite the fit translation, so the placeholder appeared grounded
  // and the real model jumped as soon as it finished loading. The outer root owns world placement;
  // the visual child owns scale/centering/grounding and must never be rewritten by reconciliation.
  const placementRoot = new THREE.Group();
  placementRoot.name = model.name ? `${model.name}-placement` : "fitted-placement";
  placementRoot.userData.tellusFittedDimensions = {
    width: Math.abs(size.x * scale),
    height: Math.abs(size.y * scale),
    depth: Math.abs(size.z * scale),
  } satisfies FittedModelDimensions;
  const fittedVisualRoot = new THREE.Group();
  fittedVisualRoot.name = model.name ? `${model.name}-fit` : "fitted-visual";
  fittedVisualRoot.scale.setScalar(scale);
  fittedVisualRoot.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  fittedVisualRoot.add(model);
  placementRoot.add(fittedVisualRoot);
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    // Static and rigidly animated meshes have reliable transformed geometry bounds, so let the
    // renderer skip them outside both the player and ocean-reflection camera frustums. Skinned
    // vertices can sweep beyond their rest-pose bounds, so those meshes keep the conservative path.
    child.frustumCulled = !(child instanceof THREE.SkinnedMesh);
    child.castShadow = true;
    child.receiveShadow = true;
  });
  placementRoot.userData.fitGrounded = true;
  placementRoot.userData.fittedVisualRoot = fittedVisualRoot;
  return placementRoot;
}

export function placeObjectAboveGround(
  object: THREE.Object3D,
  position: Vec3,
  clearance = 0.04,
): void {
  object.position.set(position.x, position.y, position.z);
  // The vertical offset between the object's ORIGIN and the bottom of its visible body. We cache this
  // once (computed at the first placement) because re-measuring world bounds on every call is both
  // unstable for rotated/animated models AND wrong for store GLBs that carry stray geometry far below
  // the visual base — re-grounding those each call floated them metres into the air (the "asset won't
  // drop to ground" bug). With a CACHED offset, repeated lower/ground/sculpt placements move 1:1 with
  // position.y instead of snapping back to a re-measured float.
  // Place the object's ORIGIN at position.y (+ a tiny clearance). fitModelToHeight already grounds a
  // model's visible body near its local origin, so origin == foot for well-formed assets. We do NOT
  // re-measure bounds and lift by them: store GLBs often carry geometry far below the origin, and
  // bounds-grounding floated those metres into the air AND fought every subsequent move/lower (the
  // mesh jumped back up). Origin-anchored placement is stable and consistent across ground/lower/
  // move/sculpt — a model whose art sits oddly relative to its origin can be nudged with lift/lower.
  void clearance;
  object.position.y = position.y;
}

export function generatedModelHasRuntimeAnimations(model: THREE.Object3D): boolean {
  const animations = model.userData.animations;
  return Array.isArray(animations) && animations.some((clip) => clip instanceof THREE.AnimationClip);
}

export async function loadGltfObject(url: string): Promise<THREE.Object3D> {
  const cached =
    gltfObjectCache.get(url) ??
    createGltfLoader().loadAsync(url).then((gltf) => gltf.scene);
  gltfObjectCache.set(url, cached);
  return (await cached).clone(true);
}

// Parse each generated GLB once, then hand out skeleton-safe clones (handles skinned/animated models, which
// THREE's .clone() mishandles). Clones share geometry/materials with the cached original — see disposeObject,
// which skips freeing those for sharedGltf instances. Avoids re-downloading + re-parsing on every re-add /
// reconnect-snapshot replay / recovery.
export const generatedGltfCache = new Map<
  string,
  Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }>
>();

// A fresh skeleton clone has the source's rest pose. Pay for the precise skinning-aware
// vertex walk once per parsed GLB, including when several placements finish loading together.
// Key by source identity so retries, asset replacements and different LODs cannot reuse stale bounds.
const generatedRestBounds = new WeakMap<THREE.Object3D, THREE.Box3>();

// Initial world loads fire dozens of GLB parses at once; KTX2 worker transcodes under that
// contention intermittently fail (models render untextured). Gate concurrency to keep startup smooth
// and transcodes reliable.
const GLB_LOAD_CONCURRENCY = 5;
let glbLoadsActive = 0;
const glbLoadWaiters: Array<() => void> = [];
const acquireGlbSlot = async (): Promise<void> => {
  if (glbLoadsActive < GLB_LOAD_CONCURRENCY) {
    glbLoadsActive++;
    return;
  }
  await new Promise<void>((resolve) => glbLoadWaiters.push(resolve));
  glbLoadsActive++;
};
const releaseGlbSlot = () => {
  glbLoadsActive--;
  glbLoadWaiters.shift()?.();
};

export async function loadGeneratedGltfObject(
  url: string,
): Promise<{ model: THREE.Object3D; animations: THREE.AnimationClip[]; bounds: THREE.Box3 }> {
  let cached = generatedGltfCache.get(url);
  if (!cached) {
    const holder: { promise?: Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }> } = {};
    const pending = (async () => {
      await acquireGlbSlot();
      const startedAt = Date.now();
      try {
        const gltf = await createGltfLoader().loadAsync(url);
        // A texture failure during this load is non-fatal (model resolves with broken materials) —
        // don't cache it and mark the url so the world retries it shortly.
        if (textureErrorSince(startedAt)) {
          if (generatedGltfCache.get(url) === holder.promise) generatedGltfCache.delete(url);
          textureFailedModelUrls.add(url);
        } else {
          textureFailedModelUrls.delete(url);
        }
        return { scene: gltf.scene, animations: gltf.animations };
      } finally {
        releaseGlbSlot();
      }
    })();
    holder.promise = pending;
    cached = pending;
    // Drop failed loads from the cache so a transient error (network, decoder not ready yet) can be
    // retried instead of pinning a rejected promise for the whole session.
    cached.catch(() => {
      if (generatedGltfCache.get(url) === cached) generatedGltfCache.delete(url);
    });
    generatedGltfCache.set(url, cached);
  }
  const { scene, animations } = await cached;
  const model = skeletonClone(scene);
  let bounds = generatedRestBounds.get(scene);
  if (!bounds) {
    bounds = measureModelBounds(model);
    generatedRestBounds.set(scene, bounds);
  }
  return { model, animations, bounds: bounds.clone() };
}

export function prepareSkyboxModel(
  model: THREE.Object3D,
  sourceUrl?: string,
): THREE.Object3D {
  let rotationSpeed: unknown;
  let horizonOffset: unknown;
  let yawOffset: unknown;
  model.traverse((child) => {
    rotationSpeed ??= child.userData.tellusSkyboxRotationSpeed;
    horizonOffset ??= child.userData.tellusSkyboxHorizonOffset;
    yawOffset ??= child.userData.tellusSkyboxYawOffset;
  });
  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const largestAxis = Math.max(size.x, size.y, size.z);
  const scale = largestAxis > 0 ? 520 / largestAxis : 1;

  model.name = "tellus-external-skybox";
  model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  const modelVerticalOffset = sourceUrl ? SKYBOX_MODEL_VERTICAL_OFFSETS[sourceUrl] ?? 0 : 0;
  if (modelVerticalOffset) {
    model.position.y += modelVerticalOffset;
    model.userData.skyboxModelVerticalOffset = modelVerticalOffset;
  }
  model.scale.setScalar(scale);
  model.renderOrder = -100;
  model.userData.skyboxBoundsCenter = center;
  model.userData.skyboxBoundsScale = scale;
  if (typeof rotationSpeed === "number" && Number.isFinite(rotationSpeed)) {
    model.userData.skyboxRotationSpeed = rotationSpeed;
  }
  const skyboxHorizonOffset =
    typeof horizonOffset === "number" && Number.isFinite(horizonOffset)
      ? horizonOffset
      : 0;
  if (skyboxHorizonOffset) {
    model.userData.skyboxHorizonOffset = skyboxHorizonOffset;
  }
  if (typeof yawOffset === "number" && Number.isFinite(yawOffset)) {
    model.rotation.y = yawOffset;
    model.userData.skyboxYawOffset = yawOffset;
  }

  model.traverse((child) => {
    child.frustumCulled = false;
    if (!(child instanceof THREE.Mesh)) return;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    const skyMaterials = materials.map((material) => {
      const mappedMaterial = material as MaterialWithTextureMaps;
      const map = mappedMaterial.map ?? mappedMaterial.emissiveMap ?? null;
      if (map && skyboxHorizonOffset) {
        map.offset.y = skyboxHorizonOffset;
        map.needsUpdate = true;
      }
      const skyMaterial = new THREE.MeshBasicMaterial({
        map,
        color: map ? 0xffffff : 0xaac8f2,
        side: THREE.DoubleSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
        toneMapped: false,
      });
      material.side = THREE.DoubleSide;
      material.depthWrite = false;
      return skyMaterial;
    });
    child.material = Array.isArray(child.material) ? skyMaterials : skyMaterials[0];
  });

  return model;
}

export function collectSkyboxTintMaterials(
  model: THREE.Object3D,
): THREE.MeshBasicMaterial[] {
  const materials: THREE.MeshBasicMaterial[] = [];
  model.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const meshMaterials = Array.isArray(child.material)
      ? child.material
      : [child.material];
    for (const material of meshMaterials) {
      if (material instanceof THREE.MeshBasicMaterial) {
        materials.push(material);
      }
    }
  });
  return materials;
}

export function prepareMoonModel(model: THREE.Object3D): {
  model: THREE.Object3D;
  materials: THREE.MeshStandardMaterial[];
} {
  const bounds = new THREE.Box3().setFromObject(model);
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const largestAxis = Math.max(size.x, size.y, size.z);
  const scale = largestAxis > 0 ? MOON_SIZE / largestAxis : 1;
  const moonMaterials: THREE.MeshStandardMaterial[] = [];

  model.name = "tellus-moon";
  model.scale.setScalar(scale);
  model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  model.renderOrder = -80;

  model.traverse((child) => {
    child.frustumCulled = false;
    if (!(child instanceof THREE.Mesh)) return;
    child.renderOrder = -80;
    child.castShadow = false;
    child.receiveShadow = false;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    const preparedMaterials = materials.map((material) => {
      const mappedMaterial = material as MaterialWithTextureMaps;
      const moonMaterial = new THREE.MeshStandardMaterial({
        map: mappedMaterial.map ?? null,
        emissiveMap: mappedMaterial.map ?? null,
        color: 0xf4f0e6,
        emissive: 0xffffff,
        emissiveIntensity: 1.8,
        roughness: 0.72,
        metalness: 0,
        transparent: false,
        opacity: 1,
        depthTest: true,
        depthWrite: false,
      });
      moonMaterials.push(moonMaterial);
      return moonMaterial;
    });
    child.material = Array.isArray(child.material)
      ? preparedMaterials
      : preparedMaterials[0];
  });

  return { model, materials: moonMaterials };
}

export async function loadSkyboxModel(primaryUrl = runtimeConfig.skyboxUrl): Promise<
  { model: THREE.Object3D; url: string } | null
> {
  const urls = [
    primaryUrl,
    ...SKYBOX_FALLBACK_URLS,
  ].filter(
    (url, index, all): url is string =>
      typeof url === "string" &&
      url.trim().length > 0 &&
      all.indexOf(url) === index,
  );

  for (const url of urls) {
    try {
      const model = await loadGltfObject(url);
      return { model: prepareSkyboxModel(model, url), url };
    } catch {
      continue;
    }
  }

  return null;
}

export function assetTargetHeight(thing: GeneratedThing): number {
  return worldThingTargetHeight(thing);
}

export async function loadGeneratedModel(
  url: string,
  thing: GeneratedThing,
  rendererIsWebGPU = false,
): Promise<THREE.Object3D> {
  // A raw asset-store URL (e.g. the Hyades 3D backend's https://3d.flobots.xyz/api/view/{id}) has no
  // CORS header, so loading it cross-origin fails silently. Route it through the same-origin /api/assets
  // proxy so generated models render the moment they finish — no manual library re-add. No-op for
  // procedural://, data:, /generated-assets, and already-proxied urls.
  url = proxiedGeneratedModelUrl(url);
  // procedural:// assets build locally (no fetch) and then ride the exact same fit/rotate/place
  // pipeline as a downloaded GLB.
  const proceduralUrl = sanitizeProceduralModelUrl(url);
  if (proceduralUrl) {
    const procedural = buildProceduralModel(proceduralUrl, rendererIsWebGPU);
    if (procedural) {
      procedural.name = `procedural-${thing.id}`;
      const fittedProc = fitModelToHeight(procedural, assetTargetHeight(thing));
      fittedProc.userData = {
        ...fittedProc.userData, tellusId: thing.id, kind: thing.kind,
        sharedProcedural: procedural.userData.sharedProcedural,
        batchableArchetype: procedural.userData.batchableArchetype,
      };
      applyThingRotation(fittedProc, thing);
      if (isFreeMovingVehicle(thing)) {
        fittedProc.position.set(thing.position.x, thing.position.y, thing.position.z);
      } else {
        placeObjectAboveGround(fittedProc, thing.position, 0.08);
      }
      return fittedProc;
    }
  }
  // VRM things (auton/Atlantean store models — skin + VRMC_vrm, zero embedded clips) render static
  // through the plain GLTFLoader path; mount them as a real VRM rig instead so a retargeted VRMA idle
  // clip loops by default (or the thing's picked clip). Falls through to the GLB path for plain GLBs
  // (tryLoadVrmObject resolves null) and on any load error.
  try {
    const vrmObject = await tryLoadVrmObject(url, rendererIsWebGPU);
    if (vrmObject) {
      const rig = new VrmObjectRig(vrmObject.vrm, vrmObject.clips);
      const fittedVrm = fitModelToHeight(vrmObject.scene, assetTargetHeight(thing));
      fittedVrm.userData = {
        ...fittedVrm.userData,
        tellusId: thing.id,
        kind: thing.kind,
        vrmObjectRig: rig,
      };
      applyThingRotation(fittedVrm, thing);
      if (isFreeMovingVehicle(thing)) {
        fittedVrm.position.set(thing.position.x, thing.position.y, thing.position.z);
      } else {
        placeObjectAboveGround(fittedVrm, thing.position, 0.08);
      }
      return fittedVrm;
    }
  } catch (error) {
    console.warn("VRM object load failed; falling back to the plain GLB path", error);
  }
  const { model, animations, bounds } = await loadGeneratedGltfObject(url);
  model.name = `pixel3d-${thing.id}`;
  if (
    thing.assetStoreModelId &&
    ASSET_BACKED_PROCPLANT_OPAQUE_MODEL_IDS.has(thing.assetStoreModelId)
  ) {
    forceOpaqueFoliageMaterials(model);
  }
  const fitted = fitModelToHeight(model, assetTargetHeight(thing), bounds);
  fitted.userData = { ...fitted.userData, tellusId: thing.id, kind: thing.kind, sharedGltf: true };
  if (animations.length > 0) {
    fitted.userData.animations = animations;
  }
  applyThingRotation(fitted, thing);
  if (isFreeMovingVehicle(thing)) {
    fitted.position.set(thing.position.x, thing.position.y, thing.position.z);
  } else {
    placeObjectAboveGround(fitted, thing.position, 0.08);
  }
  return fitted;
}

const forceOpaqueFoliageMaterials = (root: THREE.Object3D) => {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      material.transparent = false;
      material.opacity = 1;
      material.depthWrite = true;
      material.depthTest = true;
      material.side = THREE.DoubleSide;
      material.blending = THREE.NormalBlending;
      if ("alphaTest" in material) {
        const mat = material as THREE.Material & { alphaTest: number; alphaMap?: THREE.Texture | null; map?: THREE.Texture | null };
        mat.alphaTest = Math.max(mat.alphaTest || 0, mat.alphaMap || mat.map ? 0.45 : 0);
      }
      material.needsUpdate = true;
    }
  });
};

export function createPondWater(options: {
  center?: { x: number; z: number };
  radius?: number;
  waterLevel?: number;
  animated?: boolean;
  simulated?: boolean;
  baseSurface?: boolean;
  waterSettings?: Partial<WaterSettings>;
} = {}): THREE.Group {
  const group = new THREE.Group();
  group.name = "tellus-pond-water";
  group.userData = { waterSurface: true };

  const center = options.center ?? POND_CENTER;
  const radius = options.radius ?? POND_RADIUS;
  const waterLevel = options.waterLevel ?? pondWaterLevel();
  const waterSettings = resolvedWaterSettings(options.waterSettings);
  const palette = WATER_STYLE_COLORS[waterSettings.style];
  const pondColor = new THREE.Color(palette.deep).lerp(new THREE.Color(palette.shallow), 0.62);
  const baseSurface = options.baseSurface !== false;
  // Keep the fixed-size GPU simulation inexpensive, but map it across the full
  // semantic pond so outgoing rings can dissipate at the shoreline.
  const simulationRadius = options.simulated ? Math.min(radius, 36) : radius;
  const simulation = options.simulated
    ? createPondRippleSimulation({
        center,
        radius: simulationRadius,
        waterSettings,
        deepColor: palette.deep,
        shallowColor: palette.shallow,
        foamColor: palette.foam,
      })
    : null;
  const waterGeometry = new THREE.CircleGeometry(radius, 96);
  const water = new THREE.Mesh(
    waterGeometry,
    new THREE.MeshPhysicalMaterial({
      color: pondColor,
      roughness: 0.1,
      metalness: 0.02,
      clearcoat: 0.96,
      clearcoatRoughness: 0.07,
      transparent: true,
      opacity: Math.min(0.84, waterSettings.opacity * 0.76),
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  water.name = "tellus-pond-surface";
  water.userData = {
    pondStillWater: true,
    pondSimulatedWater: false,
  };
  water.rotation.x = -Math.PI / 2;
  water.position.set(center.x, waterLevel, center.z);
  water.renderOrder = 2;
  water.visible = baseSurface;
  if (baseSurface) {
    const reflection = createOceanReflectionLayer(waterGeometry.clone(), waterSettings, 0.16, 256, 10);
    reflection.name = "tellus-pond-reflection";
    water.add(reflection);
  }

  const rippleSurface = simulation
    ? new THREE.Mesh(
        new THREE.PlaneGeometry(simulationRadius * 2, simulationRadius * 2, 96, 96),
        simulation.material,
      )
    : null;
  if (rippleSurface) {
    rippleSurface.name = "tellus-pond-ripple-surface";
    rippleSurface.userData.pondSimulatedWater = true;
    rippleSurface.rotation.x = -Math.PI / 2;
    rippleSurface.position.set(center.x, waterLevel + 0.025, center.z);
    rippleSurface.renderOrder = 3;
  }

  const rippleMaterial = new THREE.MeshBasicMaterial({
    color: palette.foam,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const rippleGeometry = new THREE.RingGeometry(0.82, 1, 64);
  const ripples = new THREE.Group();
  ripples.name = "tellus-pond-ripples";
  ripples.position.set(center.x, waterLevel + 0.035, center.z);
  ripples.userData = { center: { ...center }, radius };

  for (let i = 0; i < 7; i++) {
    const ripple = new THREE.Mesh(rippleGeometry, rippleMaterial.clone());
    ripple.rotation.x = -Math.PI / 2;
    ripple.visible = false;
    ripple.renderOrder = 3;
    ripple.userData = {
      rippleIndex: i,
      active: false,
      startedAt: Number.NEGATIVE_INFINITY,
      durationMs: 1400,
      strength: 0,
    };
    ripples.add(ripple);
  }

  const shore = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.96, radius * 1.08, 128),
    new THREE.MeshStandardMaterial({
      color: simulation ? 0x312d2a : 0x7b6b48,
      roughness: 0.95,
      metalness: 0,
    }),
  );
  shore.name = "tellus-pond-shore";
  shore.rotation.x = -Math.PI / 2;
  shore.position.set(center.x, waterLevel - 0.035, center.z);

  if (simulation) {
    group.userData.pondRippleSimulation = simulation;
    group.userData.disposePondSimulation = () => simulation.dispose();
    ripples.visible = false;
    shore.visible = baseSurface;
  }

  group.add(shore, water, ripples);
  if (rippleSurface) group.add(rippleSurface);
  return group;
}

export function triggerPondRipple(
  pondWater: THREE.Group,
  position: { x: number; z: number },
  nowMs: number,
  strength = 1,
): boolean {
  if (!pondWater.visible) return false;
  const simulation = pondWater.userData.pondRippleSimulation as PondRippleSimulation | undefined;
  if (simulation) {
    if (simulation.recenter(position)) {
      const surface = pondWater.getObjectByName("tellus-pond-ripple-surface");
      if (surface) {
        surface.position.x = simulation.center.x;
        surface.position.z = simulation.center.z;
      }
    }
    return simulation.queueDrop(position, nowMs, strength);
  }
  const ripples = pondWater.getObjectByName("tellus-pond-ripples");
  const center = ripples?.userData.center as { x: number; z: number } | undefined;
  const radius = Number(ripples?.userData.radius);
  if (!ripples || !center || !Number.isFinite(radius) || radius <= 0) return false;
  if (Math.hypot(position.x - center.x, position.z - center.z) > radius) return false;

  const pool = ripples.children.filter((child): child is THREE.Mesh => child instanceof THREE.Mesh);
  if (pool.length === 0) return false;
  const ripple = pool.find((child) => child.userData.active !== true) ??
    pool.reduce((oldest, child) =>
      Number(child.userData.startedAt) < Number(oldest.userData.startedAt) ? child : oldest,
    );
  const normalizedStrength = clamp(strength, 0.25, 1.5);
  ripple.position.set(position.x - center.x, 0, position.z - center.z);
  ripple.scale.setScalar(0.12 + normalizedStrength * 0.08);
  ripple.visible = true;
  ripple.userData.active = true;
  ripple.userData.startedAt = nowMs;
  ripple.userData.durationMs = 1150 + normalizedStrength * 350;
  ripple.userData.strength = normalizedStrength;
  if (ripple.material instanceof THREE.MeshBasicMaterial) {
    ripple.material.opacity = 0.34 * normalizedStrength;
  }
  return true;
}

export function positionPondRipplePatch(
  pondWater: THREE.Group,
  position: { x: number; z: number },
  waterLevel: number,
): boolean {
  const simulation = pondWater.userData.pondRippleSimulation as PondRippleSimulation | undefined;
  if (!simulation) return false;
  simulation.recenter(position);
  const surface = pondWater.getObjectByName("tellus-pond-ripple-surface");
  if (!surface) return false;
  surface.position.set(simulation.center.x, waterLevel, simulation.center.z);
  return true;
}

export function updatePondRipples(
  pondWater: THREE.Group,
  nowMs: number,
  renderer?: THREE.WebGLRenderer | null,
): void {
  const simulation = pondWater.userData.pondRippleSimulation as PondRippleSimulation | undefined;
  if (simulation && renderer) simulation.update(renderer, nowMs);
  const ripples = pondWater.getObjectByName("tellus-pond-ripples");
  const radius = Number(ripples?.userData.radius);
  if (!ripples || !Number.isFinite(radius) || radius <= 0) return;
  for (const child of ripples.children) {
    if (!(child instanceof THREE.Mesh) || child.userData.active !== true) continue;
    const startedAt = Number(child.userData.startedAt);
    const durationMs = Math.max(1, Number(child.userData.durationMs) || 1400);
    const strength = clamp(Number(child.userData.strength) || 1, 0.25, 1.5);
    const phase = clamp((nowMs - startedAt) / durationMs, 0, 1);
    if (phase >= 1) {
      child.visible = false;
      child.userData.active = false;
      if (child.material instanceof THREE.MeshBasicMaterial) child.material.opacity = 0;
      continue;
    }
    const eased = 1 - (1 - phase) ** 2;
    const maxScale = Math.min(radius * 0.52, 2.4 + strength * 1.35);
    child.scale.setScalar(THREE.MathUtils.lerp(0.12 + strength * 0.08, maxScale, eased));
    if (child.material instanceof THREE.MeshBasicMaterial) {
      child.material.opacity = 0.34 * strength * (1 - phase) ** 1.7;
    }
  }
}

export function inferGeneratedKind(
  prompt: string,
  agentId: AgentId | "visitor",
): GeneratedKind {
  const lower = prompt.toLowerCase();
  if (
    lower.includes("creature") ||
    lower.includes("companion") ||
    lower.includes("beast") ||
    lower.includes("critter") ||
    lower.includes("animal") ||
    lower.includes("fox") ||
    lower.includes("bird") ||
    lower.includes("eagle") ||
    lower.includes("horse") ||
    lower.includes("unicorn") ||
    lower.includes("dolphin") ||
    lower.includes("orca") ||
    lower.includes("whale") ||
    lower.includes("fish") ||
    lower.includes("reptile")
  )
    return "animal";
  if (
    lower.includes("hut") ||
    lower.includes("house") ||
    lower.includes("workshop") ||
    lower.includes("building") ||
    lower.includes("cottage") ||
    lower.includes("cabin") ||
    lower.includes("tower") ||
    lower.includes("lantern") ||
    lower.includes("bridge") ||
    lower.includes("dock") ||
    lower.includes("boat") ||
    lower.includes("tool") ||
    lower.includes("vehicle") ||
    lower.includes("statue") ||
    lower.includes("object") ||
    lower.includes("prop")
  )
    return "object";
  if (
    lower.includes("tree") ||
    lower.includes("apple") ||
    lower.includes("forest") ||
    lower.includes("sapling")
  )
    return "tree";
  if (
    lower.includes("balloon") ||
    lower.includes("airship") ||
    lower.includes("zeppelin")
  )
    return "balloon";
  if (lower.includes("flower") || lower.includes("moss")) return "flower";
  if (
    lower.includes("stone") ||
    lower.includes("rock") ||
    lower.includes("cairn")
  )
    return "stone";
  if (lower.includes("path") || lower.includes("trail")) return "path";
  if (lower.includes("shrine") || lower.includes("altar")) return "shrine";
  if (lower.includes("seed")) return "seed";
  if (agentId === "sol") return rand(Date.now()) > 0.55 ? "stone" : "shrine";
  if (agentId === "mira") return rand(Date.now()) > 0.5 ? "animal" : "flower";
  return "object";
}

export function promptAccent(prompt: string): number {
  let hash = 0;
  for (let i = 0; i < prompt.length; i++) {
    hash = (hash * 31 + prompt.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  const color = new THREE.Color().setHSL(hue / 360, 0.55, 0.58);
  return color.getHex();
}

export function kindColor(kind: GeneratedKind, prompt: string): number {
  if (kind === "tree")
    return prompt.toLowerCase().includes("apple") ? 0x68a845 : 0x4f8f3a;
  if (kind === "flower") return 0xe7a0cf;
  if (kind === "stone") return 0x9b9b90;
  if (kind === "animal") return 0xb9824b;
  if (kind === "path") return 0x9a7447;
  if (kind === "shrine") return 0x7d83b5;
  if (kind === "balloon") return 0xf0a65f;
  if (kind === "object") return promptAccent(prompt);
  return 0xd3c17a;
}

export function createGeneratedMesh(thing: GeneratedThing): THREE.Object3D {
  const material = new THREE.MeshStandardMaterial({
    color: thing.color,
    roughness: 0.85,
    metalness: 0,
  });
  const group = new THREE.Group();
  group.name = thing.id;
  group.userData = { tellusId: thing.id, kind: thing.kind };

  if (thing.generationStatus === "failed") {
    group.userData.failedAsset = true;
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.18, 0.9),
      new THREE.MeshStandardMaterial({
        color: 0x4a1616,
        roughness: 0.9,
        metalness: 0,
      }),
    );
    base.position.y = 0.09;
    const markerMaterial = new THREE.MeshStandardMaterial({
      color: 0xff6f4f,
      emissive: 0x4a1008,
      roughness: 0.72,
      metalness: 0,
    });
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.25, 8), markerMaterial);
    post.position.y = 0.82;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.16, 0.16), markerMaterial);
    cap.position.y = 1.52;
    const capCross = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.5), markerMaterial);
    capCross.position.y = 1.52;
    group.add(base, post, cap, capCross);
    placeObjectAboveGround(group, thing.position, 0.04);
    return group;
  }

  if (thing.kind === "tree") {
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.22, 1.6, 8),
      new THREE.MeshStandardMaterial({ color: 0x6d4a2d }),
    );
    trunk.position.y = 0.8 * thing.scale;
    trunk.scale.multiplyScalar(thing.scale);
    const crown = new THREE.Mesh(
      new THREE.SphereGeometry(0.85, 14, 10),
      material,
    );
    crown.position.y = 1.95 * thing.scale;
    crown.scale.setScalar(thing.scale);
    const fruit = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0xb9352d }),
    );
    fruit.position.set(
      0.35 * thing.scale,
      2.1 * thing.scale,
      0.32 * thing.scale,
    );
    group.add(trunk, crown, fruit);
  } else if (thing.kind === "flower") {
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.035, 0.55, 6),
      new THREE.MeshStandardMaterial({ color: 0x407a35 }),
    );
    stem.position.y = 0.28;
    const bloom = new THREE.Mesh(
      new THREE.SphereGeometry(0.18 * thing.scale, 10, 8),
      material,
    );
    bloom.position.y = 0.62;
    group.add(stem, bloom);
  } else if (thing.kind === "animal") {
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 12, 8),
      material,
    );
    body.scale.set(1.5, 0.75, 0.8);
    body.position.y = 0.5;
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.26, 10, 8),
      material,
    );
    head.position.set(0.62, 0.58, 0);
    group.add(body, head);
  } else if (thing.kind === "path") {
    const path = new THREE.Mesh(
      new THREE.CylinderGeometry(
        1.2 * thing.scale,
        1.2 * thing.scale,
        0.05,
        18,
      ),
      material,
    );
    path.scale.z = 0.45;
    path.position.y = 0.03;
    group.add(path);
  } else if (thing.kind === "shrine") {
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.9, 0.35, 6),
      material,
    );
    base.position.y = 0.18;
    const top = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.1, 6), material);
    top.position.y = 0.9;
    group.add(base, top);
  } else if (thing.kind === "balloon") {
    const envelope = new THREE.Mesh(
      new THREE.SphereGeometry(0.72 * thing.scale, 24, 16),
      material,
    );
    envelope.scale.set(0.9, 1.18, 0.9);
    envelope.position.y = 2.05 * thing.scale;

    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.52 * thing.scale, 0.035 * thing.scale, 8, 24),
      new THREE.MeshStandardMaterial({ color: 0xffe2a8, roughness: 0.7 }),
    );
    band.rotation.x = Math.PI / 2;
    band.position.y = 2.02 * thing.scale;

    const basket = new THREE.Mesh(
      new THREE.BoxGeometry(
        0.48 * thing.scale,
        0.34 * thing.scale,
        0.42 * thing.scale,
      ),
      new THREE.MeshStandardMaterial({ color: 0x8b5c35, roughness: 0.9 }),
    );
    basket.position.y = 0.72 * thing.scale;

    const ropeMaterial = new THREE.MeshStandardMaterial({
      color: 0x4c3b2a,
      roughness: 0.8,
    });
    const ropeOffsets = [
      [-0.26, -0.2],
      [0.26, -0.2],
      [-0.26, 0.2],
      [0.26, 0.2],
    ] as const;
    for (const [x, z] of ropeOffsets) {
      const rope = new THREE.Mesh(
        new THREE.CylinderGeometry(
          0.012 * thing.scale,
          0.012 * thing.scale,
          1.08 * thing.scale,
          6,
        ),
        ropeMaterial,
      );
      rope.position.set(x * thing.scale, 1.2 * thing.scale, z * thing.scale);
      group.add(rope);
    }

    group.add(envelope, band, basket);
  } else if (thing.kind === "object") {
    const hash = Array.from(thing.prompt).reduce(
      (sum, char) => sum + char.charCodeAt(0),
      0,
    );
    const accentMaterial = new THREE.MeshStandardMaterial({
      color: promptAccent(`${thing.prompt}:accent`),
      roughness: 0.72,
      metalness: 0.03,
    });
    const base =
      hash % 3 === 0
        ? new THREE.Mesh(
            new THREE.BoxGeometry(
              0.78 * thing.scale,
              0.5 * thing.scale,
              0.78 * thing.scale,
            ),
            material,
          )
        : hash % 3 === 1
          ? new THREE.Mesh(
              new THREE.IcosahedronGeometry(0.48 * thing.scale, 1),
              material,
            )
          : new THREE.Mesh(
              new THREE.CylinderGeometry(
                0.46 * thing.scale,
                0.58 * thing.scale,
                0.62 * thing.scale,
                7,
              ),
              material,
            );
    base.position.y = 0.36 * thing.scale;

    const crown =
      hash % 2 === 0
        ? new THREE.Mesh(
            new THREE.ConeGeometry(0.4 * thing.scale, 0.8 * thing.scale, 7),
            accentMaterial,
          )
        : new THREE.Mesh(
            new THREE.SphereGeometry(0.32 * thing.scale, 12, 8),
            accentMaterial,
          );
    crown.position.y = 0.98 * thing.scale;

    const marker = new THREE.Mesh(
      new THREE.TorusGeometry(0.48 * thing.scale, 0.025 * thing.scale, 8, 28),
      new THREE.MeshStandardMaterial({
        color: 0xf7ead1,
        roughness: 0.55,
        metalness: 0.02,
      }),
    );
    marker.rotation.x = Math.PI / 2;
    marker.position.y = 0.18 * thing.scale;

    group.add(base, crown, marker);
  } else {
    const seed = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.35 * thing.scale, 1),
      material,
    );
    seed.position.y = 0.32;
    group.add(seed);
  }

  if (isFreeMovingVehicle(thing)) {
    group.position.set(thing.position.x, thing.position.y, thing.position.z);
  } else {
    placeObjectAboveGround(group, thing.position, 0.025);
  }
  const targetHeight = assetTargetHeight(thing);
  const bounds = new THREE.Box3().setFromObject(group);
  const size = bounds.getSize(new THREE.Vector3());
  if (size.y > 0) {
    const scale = clamp(targetHeight / size.y, 0.45, 3.6);
    group.scale.multiplyScalar(scale);
    if (isFreeMovingVehicle(thing)) {
      group.position.set(thing.position.x, thing.position.y, thing.position.z);
    } else {
      placeObjectAboveGround(group, thing.position, 0.025);
    }
  }
  applyThingRotation(group, thing);
  return group;
}

export function createGenerationSwirl(thing: GeneratedThing): THREE.Object3D {
  const group = new THREE.Group();
  group.name = thing.id;
  group.userData = { tellusId: thing.id, kind: thing.kind, generatingSwirl: true };

  const primary = new THREE.Color(thing.color);
  const light = primary.clone().lerp(new THREE.Color(0xffffff), 0.58);
  const material = new THREE.MeshBasicMaterial({
    color: light,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const ringGeometry = new THREE.TorusGeometry(0.52, 0.018, 8, 56);
  for (let i = 0; i < 3; i++) {
    const ring = new THREE.Mesh(ringGeometry, material.clone());
    ring.userData = { swirlRing: i };
    ring.rotation.x = Math.PI / 2 + i * 0.62;
    ring.rotation.y = i * 0.48;
    ring.position.y = 0.55 + i * 0.22;
    ring.scale.setScalar(0.72 + i * 0.18);
    group.add(ring);
  }

  const sparkMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const sparkGeometry = new THREE.SphereGeometry(0.045, 8, 6);
  for (let i = 0; i < 7; i++) {
    const spark = new THREE.Mesh(sparkGeometry, sparkMaterial.clone());
    const angle = (i / 7) * Math.PI * 2;
    spark.userData = { swirlSpark: i, baseAngle: angle };
    spark.position.set(Math.cos(angle) * 0.56, 0.72 + i * 0.09, Math.sin(angle) * 0.56);
    group.add(spark);
  }

  group.position.set(thing.position.x, thing.position.y + 0.08, thing.position.z);
  group.userData.baseY = group.position.y;
  return group;
}

export function shouldShowGenerationSwirl(thing: GeneratedThing): boolean {
  if (thing.generationStatus === "queued" || thing.generationStatus === "generating") {
    return true;
  }
  return false;
}

export function applyThingRotation(object: THREE.Object3D, thing: GeneratedThing): void {
  object.rotation.set(thing.rotationX ?? 0, thing.rotationY, thing.rotationZ ?? 0);
}
