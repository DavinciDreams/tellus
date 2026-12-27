import type * as THREE from "three";

type Pool = { instanced: THREE.InstancedMesh[]; slotToThing: ReadonlyMap<number, string> };
type Hit = { kind: "portal" | "asset"; id: string };

function visible(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false;
  }
  return true;
}

export function pickWorldHit(
  ray: THREE.Raycaster,
  assets: ReadonlyMap<string, THREE.Object3D>,
  pools: Iterable<Pool>,
  portals: ReadonlyMap<string, THREE.Object3D>,
  mode: "press" | "grab" | "tap",
): Hit | null {
  const portal = mode === "tap" ? undefined :
    ray.intersectObjects([...portals.values()], true).find(hit => visible(hit.object));
  // Defer regular asset picking until release unless an asset might be
  // blocking a portal, or the user is trying to grab one.
  if (!portal && mode === "press") return null;

  const owners = new Map<THREE.Object3D, string>();
  const slots = new Map<THREE.Object3D, Pool["slotToThing"]>();
  for (const [id, root] of assets) {
    if (root.visible) owners.set(root, id);
  }
  for (const pool of pools) {
    for (const mesh of pool.instanced) {
      if (mesh.visible) slots.set(mesh, pool.slotToThing);
    }
  }
  // Raycaster also tests hidden children, including unused building LODs.
  for (const hit of ray.intersectObjects([...owners.keys(), ...slots.keys()], true)) {
    if (portal && hit.distance >= portal.distance) break;
    if (!visible(hit.object)) continue;
    // Instances inside a model belong to its placement. Only Tellus pools
    // use a slot number to distinguish separate placements.
    const slot = hit.instanceId === undefined ? undefined : slots.get(hit.object)?.get(hit.instanceId);
    if (slot) return { kind: "asset", id: slot };
    for (let node: THREE.Object3D | null = hit.object; node; node = node.parent) {
      const id = owners.get(node);
      if (id) return { kind: "asset", id };
    }
  }
  if (portal) {
    for (let node: THREE.Object3D | null = portal.object; node; node = node.parent) {
      const id = node.userData.portalId;
      if (typeof id === "string" && portals.has(id)) return { kind: "portal", id };
    }
  }
  return null;
}
