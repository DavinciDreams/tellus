import * as THREE from "three";
import { shoreRequest, type Mark } from "./ShorePost";
import type { GeneratedThing } from "./tellus-types";

type Sample = (x: number, z: number) => { level: number; floor: number } | null;

export function swimmer(thing: Pick<GeneratedThing, "kind" | "prompt" | "petOwnerId">) {
  return thing.kind === "animal" && !thing.petOwnerId &&
    /\b(fish|koi|goldfish|dolphin|porpoise|shark|trout|salmon|tuna)\b/i.test(thing.prompt);
}

export function swimPose(x: number, z: number, phase: number, sample: Sample) {
  const dx = Math.sin(phase) * 1.2;
  const dz = Math.sin(2 * phase) * 0.52;
  const water = sample(x + dx, z + dz);
  if (!water || water.level - water.floor < 0.5) return;
  return { x: x + dx, z: z + dz, y: water.level - 0.27 + Math.sin(phase * 3) * 0.09,
    heading: Math.atan2(1.2 * Math.cos(phase), 1.04 * Math.cos(2 * phase)) };
}

export function swim(thing: GeneratedThing, mesh: THREE.Object3D, time: number, sample: Sample) {
  const { x, z } = thing.position;
  const home = sample(x, z);
  if (!home || home.level - home.floor < 0.5) return false;
  const pose = swimPose(x, z, time * 0.00055 + x * 0.4 + z, sample);
  if (!pose) {
    mesh.position.set(x, home.level - 0.27, z);
    return true;
  }
  mesh.position.set(pose.x, pose.y, pose.z);
  mesh.rotation.y = thing.rotationY + pose.heading;
  return true;
}

function vessel(mark: Mark) {
  const root = new THREE.Group();
  const hull = new THREE.Group();
  root.add(hull);
  function piece(parent: THREE.Group, geom: THREE.BufferGeometry, color: number, x: number, y: number, z: number) {
    const part = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color }));
    part.position.set(x, y, z);
    parent.add(part);
    return part;
  }
  if (mark.vessel === "boat") {
    piece(hull, new THREE.CylinderGeometry(.48, .24, .22, 4), 0xffe5ae, 0, .07, 0).scale.z = .57;
    piece(hull, new THREE.ConeGeometry(.29, .35, 4), 0xfffaf0, 0, .3, 0).scale.z = .55;
  } else {
    piece(hull, new THREE.CylinderGeometry(.14, .14, .48, 10), 0x24bfa6, 0, .09, 0);
    piece(hull, new THREE.CylinderGeometry(.055, .14, .12, 10), 0x9be7da, 0, .39, 0);
    piece(hull, new THREE.CylinderGeometry(.06, .06, .11, 8), 0xc3894d, 0, .49, 0);
    piece(hull, new THREE.CylinderGeometry(.144, .144, .19, 10), 0xfff1c1, 0, .1, 0);
    hull.rotation.z = 1.21;
  }
  piece(root, new THREE.CylinderGeometry(.035, .045, 1.45, 6), 0x503e32, -.69, .49, 0);
  const lamp = piece(root, new THREE.CylinderGeometry(.125, .125, .26, 6), 0xffd45f, -.69, 1.24, 0);
  piece(root, new THREE.ConeGeometry(.19, .16, 6), 0x364654, -.69, 1.45, 0);
  const halo = piece(root, new THREE.SphereGeometry(.3, 8, 6), 0xffbf42, -.69, 1.24, 0);
  halo.material.transparent = true;
  halo.material.depthWrite = false;
  const { x, y, z } = mark.position;
  root.position.set(x, y, z);
  return { root, update(now: number, reduce: boolean) {
    const t = (now - mark.sentAt) / 1000;
    const pulse = reduce ? 1 : .5 + .5 * Math.sin(t * 3);
    const lit = !mark.openedAt && now >= mark.arrivesAt;
    lamp.material.color.setHex(lit ? 0xffdf63 : 0x90785e);
    halo.material.opacity = lit ? .1 + pulse * .35 : 0;
    hull.position.y = .065 + (reduce ? 0 : Math.sin(t * 1.7) * .045);
    hull.position.x = reduce ? 0 : .45 * THREE.MathUtils.clamp(1 - t / 8, 0, 1);
    hull.rotation.x = reduce ? 0 : Math.sin(t * 1.15) * .1;
  }, dispose() {
    root.removeFromParent();
    root.traverse(n => {
      if (n instanceof THREE.Mesh) { n.geometry.dispose(); n.material.dispose(); }
    });
  } };
}

export function shoreScene(scene: THREE.Scene, visitor: string) {
  const active = new Map<string, ReturnType<typeof vessel>>();
  let disposed = false;
  let busy = false;
  let next = 0;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const refresh = () => { next = 0; };
  window.addEventListener("tellus-shore-refresh", refresh);
  async function poll() {
    busy = true;
    try {
      const reply = await shoreRequest(visitor, "look");
      if (disposed) return;
      if (reply.error) return;
      const ids = new Set(reply.marks.map(m => m.id + "/" + m.openedAt));
      for (const [key, item] of active) {
        if (ids.has(key)) continue;
        item.dispose();
        active.delete(key);
      }
      for (const m of reply.marks) {
        const key = m.id + "/" + m.openedAt;
        if (active.has(key)) continue;
        const item = vessel(m);
        scene.add(item.root);
        active.set(key, item);
      }
    } catch { next = Date.now() + 60000; }
    finally { busy = false; }
  }
  return { tick(enabled: boolean) {
    const now = Date.now();
    if (enabled && now >= next && !busy && !document.hidden) {
      next = now + 9000;
      void poll();
    }
    for (const item of active.values()) item.update(now, motion.matches);
  }, dispose() {
    disposed = true;
    window.removeEventListener("tellus-shore-refresh", refresh);
    for (const item of active.values()) item.dispose();
    active.clear();
  } };
}
