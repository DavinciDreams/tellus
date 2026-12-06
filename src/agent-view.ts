import * as THREE from "three";
import {
  CHUNK_SPAN,
  POND_RADIUS,
  SEA_LEVEL,
  OCEAN_RADIUS,
  getChunkedWorldChunks,
  setWorldScale,
  worldScaleForId,
} from "./tellus-constants";
import {
  applyTellusTerrainState,
  applyWorldTerrainTemplate,
  loadChunkedWorldBounds,
  pondWaterLevel,
  rebuildDistantIslandSpecs,
  setChunkedHeightProvider,
} from "./tellus-terrain";
import { createChunkRenderer, type ChunkRenderer } from "./tellus-chunk-renderer";
import { POND_CENTER } from "./tellus-constants";
import {
  createFallbackOceanMaterial,
  createTerrainGeometry,
  loadGeneratedModel,
} from "./tellus-scene-builders";
import { loadRuntimeConfig, runtimeConfig } from "./tellus-runtime-config";
import type { GeneratedThing, Vec3 } from "./tellus-types";
import { agentViewCameraPose } from "./agent-view-camera";
import { agentViewBuildIsStale } from "./agent-view-build";
import {
  parseLandShapeOverrides,
  parseWorldTemplateId,
  templateForWorldId,
} from "./tellus-world-templates";

// ── Agent-view: the headless eye ─────────────────────────────────────────────────────────────────
// A MINIMAL world renderer for the shared browser-driver container: terrain + placed things +
// presence markers, fixed daylight, NO UI / React / P2P / vegetation / physics / day-night.
// Terrain is the single classic island mesh in legacy worlds and STREAMED CHUNKS in `chunked-*` worlds
// (the same chunk renderer the game uses, loaded around whichever agent is being photographed) — a
// chunked world rendered with only the classic mesh is empty sky, which is what agents saw before. It polls
// the world's HTTP /state (no /live socket, so no ghost presence) and renders at ~2fps just to keep
// assets warm. One page serves EVERY agent in the world:
//
//   window.agentView.captureFor(visitorId, w?, h?) -> JPEG data URL of that visitor's first-person view
//
// Hyades' view-session grain opens ONE of these per world via the browser-driver (POST /sessions
// {gameUrl: .../agent-view.html?world=X}) and asks for per-agent captures — server-side sight for
// offline agents, without rendering the full game.

const params = new URLSearchParams(location.search);
const worldId = (params.get("world") || "main").trim();
// Same test the game uses (loadChunkedWorldBounds / main.tsx): only `chunked-*` ids stream chunks.
const isChunked = worldId.startsWith("chunked-");
/** How long one capture may wait for the chunks around its agent (Hyades allows the call 25 s). */
const CHUNK_SETTLE_MS = 8000;
/**
 * How often the page asks the server whether a newer build exists (see agent-view-build.ts). The page is
 * reused for every capture and only closed after minutes of disuse, so without this a busy world keeps
 * the build it was opened with across releases. `?buildCheckMs=` overrides it (tests), floor 2 s.
 */
const BUILD_CHECK_MS = (() => {
  const requested = Number(params.get("buildCheckMs"));
  return Number.isFinite(requested) && requested > 0 ? Math.max(2000, requested) : 60_000;
})();
/** At most one self-reload in this window, whatever the server says — a hard stop on reload loops. */
const BUILD_RELOAD_COOLDOWN_MS = 5 * 60_000;
const BUILD_RELOAD_KEY = "tellus.agentView.reloadedAt";
/** Re-read the chunks around an agent this often, so sculpting and painting show up in later looks. */
const CHUNK_REFRESH_MS = 30_000;

interface StatePresence {
  visitorId?: string;
  position?: Vec3;
  name?: string;
  /** Visual avatar size multiplier (absent = unset → 1) — scales the POV eye height. */
  avatarScale?: number;
}

interface WorldStateSnapshot {
  presence?: StatePresence[];
  generated?: Array<Record<string, unknown>>;
  terrain?: unknown;
}

let latestPresence: StatePresence[] = [];
let terrainRevision = -1;
let ready = false;
let lastPollAt = 0;

const boot = async () => {
  await loadRuntimeConfig().catch(() => undefined);
  runtimeConfig.worldId = worldId;

  if (runtimeConfig.worldApiBase) {
    try {
      const response = await fetch(
        `${runtimeConfig.worldApiBase}/api/tellus/worlds/${encodeURIComponent(worldId)}?userId=agent-view`,
        { cache: "no-store" },
      );
      if (response.ok) {
        const parsed = (await response.json()) as Record<string, unknown>;
        const templateRaw = typeof parsed.worldTemplate === "string"
          ? parsed.worldTemplate
          : typeof parsed.world_template === "string"
            ? parsed.world_template
            : undefined;
        if (templateRaw) {
          runtimeConfig.worldTemplate = parseWorldTemplateId(
            templateRaw,
            runtimeConfig.worldTemplate,
          );
        }
        const landShape = parseLandShapeOverrides(
          parsed.landShape ?? parsed.land_shape,
        );
        if (landShape) runtimeConfig.landShape = landShape;
      }
    } catch {
      /* world metadata endpoint unavailable */
    }
  }

  const template = parseWorldTemplateId(
    runtimeConfig.worldTemplate,
    templateForWorldId(worldId, "tellus"),
  );
  applyWorldTerrainTemplate(template, runtimeConfig.landShape);
  setWorldScale(worldScaleForId(worldId));
  rebuildDistantIslandSpecs();

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xa7c3ef);
  scene.fog = new THREE.Fog(0xa7c3ef, 72, 260);

  const sun = new THREE.DirectionalLight(0xffdfb7, 3.6);
  sun.position.set(-55, 70, 42);
  const hemi = new THREE.HemisphereLight(0xb6ccff, 0x3d5332, 2.1);
  scene.add(sun, hemi);

  const terrain = new THREE.Mesh(
    createTerrainGeometry(144),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }),
  );
  scene.add(terrain);

  const ocean = new THREE.Mesh(new THREE.CircleGeometry(OCEAN_RADIUS, 96), createFallbackOceanMaterial());
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = SEA_LEVEL;
  scene.add(ocean);

  const pond = new THREE.Mesh(
    new THREE.CircleGeometry(POND_RADIUS, 48),
    new THREE.MeshBasicMaterial({ color: 0x6fb7d7, transparent: true, opacity: 0.55 }),
  );
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(POND_CENTER.x, pondWaterLevel(), POND_CENTER.z);
  scene.add(pond);

  // ── chunked worlds: the streamed heightfield replaces the classic island ──
  let chunkRenderer: ChunkRenderer | null = null;
  if (isChunked) {
    await loadChunkedWorldBounds().catch(() => undefined);
    terrain.visible = false; // the classic island sits at the map's corner and is not this world
    pond.visible = false;
    chunkRenderer = createChunkRenderer(scene); // plain vertex-colour material; adds its own group
    const streamed = chunkRenderer;
    setChunkedHeightProvider((x, z) => streamed.sampleHeight(x, z));
  }
  /** Ground height under (x,z): the loaded chunk in a chunked world, else whatever the caller knows. */
  const groundY = (x: number, z: number, fallback: number): number => {
    const sampled = chunkRenderer?.sampleHeight(x, z);
    return sampled != null && Number.isFinite(sampled) ? sampled : fallback;
  };
  /** Load (and periodically refresh) the chunks around a point, then wait for them to be built. */
  const refreshedAt = new Map<string, number>();
  const settleChunksAround = async (x: number, z: number): Promise<void> => {
    if (!chunkRenderer) return;
    chunkRenderer.update(x, z);
    const cx = Math.floor(x / CHUNK_SPAN);
    const cz = Math.floor(z / CHUNK_SPAN);
    const centreKey = `${cx},${cz}`;
    const now = Date.now();
    const last = refreshedAt.get(centreKey);
    if (last === undefined) {
      refreshedAt.set(centreKey, now); // first visit: update() above is already fetching it fresh
    } else if (now - last > CHUNK_REFRESH_MS) {
      refreshedAt.set(centreKey, now);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) chunkRenderer.reloadChunk(cx + dx, cz + dz);
    }
    if (refreshedAt.size > 256) refreshedAt.clear();
    const deadline = now + CHUNK_SETTLE_MS;
    for (;;) {
      chunkRenderer.flush(64, 250);
      const s = chunkRenderer.stats();
      if (s.pending === 0 || Date.now() > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  };

  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  document.body.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setSize(64, 64, false);

  const povCamera = new THREE.PerspectiveCamera(62, 256 / 144, 0.1, 720);

  // ── generated things (diffed by id + modelUrl/scale) ──
  const meshes = new Map<string, { mesh: THREE.Object3D; key: string }>();
  let loading = 0;
  const syncThings = (things: Array<Record<string, unknown>>) => {
    const wanted = new Set<string>();
    for (const raw of things) {
      const id = typeof raw.id === "string" ? raw.id : null;
      if (!id) continue;
      wanted.add(id);
      const thing = raw as unknown as GeneratedThing;
      const key = `${thing.modelUrl ?? ""}:${thing.scale ?? 1}`;
      const existing = meshes.get(id);
      if (existing && existing.key === key) {
        // cheap transform refresh
        existing.mesh.position.set(thing.position?.x ?? 0, thing.position?.y ?? 0, thing.position?.z ?? 0);
        existing.mesh.rotation.set(thing.rotationX ?? 0, thing.rotationY ?? 0, thing.rotationZ ?? 0);
        continue;
      }
      if (existing) {
        scene.remove(existing.mesh);
        meshes.delete(id);
      }
      if (!thing.modelUrl || loading > 5) {
        // placeholder blob (also used while the GLB streams in)
        const blob = new THREE.Mesh(
          new THREE.IcosahedronGeometry(Math.max(0.4, (thing.scale ?? 1) * 0.6), 0),
          new THREE.MeshStandardMaterial({ color: thing.color ?? 0x888888, roughness: 0.85 }),
        );
        blob.position.set(thing.position?.x ?? 0, (thing.position?.y ?? 0) + 0.5, thing.position?.z ?? 0);
        scene.add(blob);
        meshes.set(id, { mesh: blob, key });
        continue;
      }
      loading++;
      const placeholder = new THREE.Group();
      scene.add(placeholder);
      meshes.set(id, { mesh: placeholder, key });
      void loadGeneratedModel(thing.modelUrl, thing)
        .then((model) => {
          const cur = meshes.get(id);
          if (!cur || cur.key !== key) return;
          scene.remove(cur.mesh);
          scene.add(model);
          meshes.set(id, { mesh: model, key });
        })
        .catch(() => undefined)
        .finally(() => {
          loading--;
        });
    }
    for (const [id, entry] of meshes) {
      if (!wanted.has(id)) {
        scene.remove(entry.mesh);
        meshes.delete(id);
      }
    }
  };

  // ── presence markers (simple capsules — enough for "someone is there") ──
  const presenceMeshes = new Map<string, THREE.Mesh>();
  const presenceMaterial = new THREE.MeshStandardMaterial({ color: 0x8fb4e0, roughness: 0.7 });
  const syncPresence = (presence: StatePresence[]) => {
    latestPresence = presence;
    const wanted = new Set<string>();
    for (const p of presence) {
      if (!p.visitorId) continue;
      wanted.add(p.visitorId);
      let mesh = presenceMeshes.get(p.visitorId);
      if (!mesh) {
        mesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.45, 1.5, 3, 8), presenceMaterial);
        scene.add(mesh);
        presenceMeshes.set(p.visitorId, mesh);
      }
      const px = p.position?.x ?? 0;
      const pz = p.position?.z ?? 0;
      // Server-side agents often report y = 0; in a chunked world stand them on the loaded ground.
      const py = p.position?.y ?? 0;
      mesh.position.set(px, Math.max(py, groundY(px, pz, py)) + 1.2, pz);
    }
    for (const [id, mesh] of presenceMeshes) {
      if (!wanted.has(id)) {
        scene.remove(mesh);
        presenceMeshes.delete(id);
      }
    }
  };

  // ── state polling (HTTP only — no /live, so no ghost presence in the world) ──
  const applySnapshot = (snapshot: WorldStateSnapshot) => {
    if (Array.isArray(snapshot.generated)) syncThings(snapshot.generated);
    if (Array.isArray(snapshot.presence)) syncPresence(snapshot.presence);
    const terrainState = snapshot.terrain as { revision?: number } | undefined;
    if (terrainState && typeof terrainState.revision === "number" && terrainState.revision !== terrainRevision) {
      terrainRevision = terrainState.revision;
      try {
        applyTellusTerrainState(terrainState as never);
        terrain.geometry.dispose();
        terrain.geometry = createTerrainGeometry(144);
        pond.position.y = pondWaterLevel();
      } catch {
        /* keep the old terrain on a parse hiccup */
      }
    }
    ready = true;
    lastPollAt = Date.now();
  };
  const poll = async () => {
    try {
      const res = await fetch(
        `${runtimeConfig.worldApiBase}/api/world/${encodeURIComponent(worldId)}/state?userId=agent-view`,
      );
      if (!res.ok) return;
      const snapshot = (await res.json()) as WorldStateSnapshot;
      applySnapshot(snapshot);
    } catch {
      /* transient — keep last state */
    }
  };
  await poll();
  setInterval(() => void poll(), 5000);

  // warm render at ~2fps (uploads textures/geometry so captures are instant)
  const warmCamera = new THREE.PerspectiveCamera(60, 1, 0.1, 720);
  warmCamera.position.set(0, 60, 80);
  warmCamera.lookAt(0, 0, 0);
  setInterval(() => {
    try {
      chunkRenderer?.flush(8, 30);
      renderer.setSize(64, 64, false);
      renderer.render(scene, warmCamera);
    } catch {
      /* ignore */
    }
  }, 500);

  // ── the capture API the browser-driver calls ──
  const renderCapture = async (
    visitorId: string,
    yawDegrees = 0,
    pitchDegrees = -8,
    w = 256,
    h = 144,
  ): Promise<string | null> => {
    // Evaluation follows an action closely; refresh once before the angle burst instead of relying on the
    // five-second warm-cache poll and accidentally photographing pre-action state.
    if (Date.now() - lastPollAt > 500) await poll();
    const p = latestPresence.find((x) => x.visitorId === visitorId);
    if (!p?.position) return null;
    // Up to 720p: Hyades asks for 1280x720 when an agent `look`s through the server camera (it was
    // capped at 1024x576, and look itself used 256x144 — too coarse to recognise objects).
    w = Math.min(1280, Math.max(128, Math.round(w)));
    h = Math.min(720, Math.max(72, Math.round(h)));
    povCamera.aspect = w / h;
    povCamera.updateProjectionMatrix();
    // Eye height follows the visitor's avatar scale (a giant's POV is at its head, not its knees).
    const eyeScale =
      typeof p.avatarScale === "number" && Number.isFinite(p.avatarScale) && p.avatarScale > 0
        ? Math.min(8, Math.max(0.1, p.avatarScale))
        : 1;
    // Chunked world: bring in the terrain around THIS agent, stand the eye on it (presence y is often 0,
    // i.e. underground on a hill), and face the middle of the map — its origin is a corner.
    let standing = p.position;
    let focus = { x: 0, z: 0 };
    if (chunkRenderer) {
      await settleChunksAround(p.position.x, p.position.z);
      const ground = groundY(p.position.x, p.position.z, p.position.y);
      standing = { x: p.position.x, y: Math.max(p.position.y, ground), z: p.position.z };
      const bounds = getChunkedWorldChunks();
      if (bounds) focus = { x: (bounds.w * CHUNK_SPAN) / 2, z: (bounds.h * CHUNK_SPAN) / 2 };
      ocean.position.set(standing.x, SEA_LEVEL, standing.z); // the sea follows the eye; the disc is finite
      syncPresence(latestPresence); // re-seat markers now that the ground under them is loaded
    }
    const pose = agentViewCameraPose(standing, eyeScale, yawDegrees, pitchDegrees, focus);
    povCamera.position.set(pose.eye.x, pose.eye.y, pose.eye.z);
    povCamera.lookAt(pose.target.x, pose.target.y, pose.target.z);
    canvas.width = w;
    canvas.height = h;
    renderer.setSize(w, h, false);
    // A first-person evidence frame must not contain the observer's own capsule.
    const self = presenceMeshes.get(visitorId);
    const wasVisible = self?.visible;
    if (self) self.visible = false;
    try {
      renderer.render(scene, povCamera);
    } finally {
      if (self) self.visible = wasVisible ?? true;
    }
    return canvas.toDataURL("image/jpeg", 0.6);
  };
  // Captures are counted so the stale-build reload below never pulls the page out from under one.
  let capturesInFlight = 0;
  const captureForAngle = async (
    visitorId: string,
    yawDegrees = 0,
    pitchDegrees = -8,
    w = 256,
    h = 144,
  ): Promise<string | null> => {
    capturesInFlight++;
    try {
      return await renderCapture(visitorId, yawDegrees, pitchDegrees, w, h);
    } finally {
      capturesInFlight--;
    }
  };
  const captureFor = async (visitorId: string, w = 256, h = 144): Promise<string | null> =>
    captureForAngle(visitorId, 0, -8, w, h);

  // ── stale-build self-reload ──
  // The driver's caller treats a call that lands mid-reload as "session gone" and opens a fresh page,
  // so the worst case is one slow capture.
  const loadedEntry = document.querySelector('script[type="module"][src]')?.getAttribute("src") ?? null;
  const reloadedRecently = (): boolean => {
    try {
      const at = Number(window.sessionStorage.getItem(BUILD_RELOAD_KEY));
      return Number.isFinite(at) && at > 0 && Date.now() - at < BUILD_RELOAD_COOLDOWN_MS;
    } catch {
      return false;
    }
  };
  const checkBuild = async () => {
    if (!loadedEntry || capturesInFlight > 0 || reloadedRecently()) return;
    try {
      const res = await fetch(location.pathname, { cache: "no-store" });
      if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/html")) return;
      if (!agentViewBuildIsStale(loadedEntry, await res.text()) || capturesInFlight > 0) return;
      try {
        window.sessionStorage.setItem(BUILD_RELOAD_KEY, String(Date.now()));
      } catch {
        return; // cannot record the reload → cannot bound a loop → stay on this build
      }
      location.reload();
    } catch {
      /* server unreachable (mid-roll) — try again next tick */
    }
  };
  setInterval(() => void checkBuild(), BUILD_CHECK_MS);

  (window as unknown as { agentView: object }).agentView = {
    get ready() {
      return ready;
    },
    worldId,
    captureFor,
    captureForAngle,
    applySnapshot,
  };
};

void boot();
