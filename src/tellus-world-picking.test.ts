import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { pickWorldHit } from "./tellus-world-picking";

const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
function box(z: number) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  mesh.position.z = -z;
  mesh.updateMatrixWorld();
  return mesh;
}

describe("world pointer picking", () => {
  it("respects depth between an existing asset and a portal on press and grab", () => {
    const door = box(6);
    door.userData.portalId = "door";
    const portals = new Map([["door", door]]);
    const boat = box(3);
    const assets = new Map([["boat", boat]]);
    for (const mode of ["press", "grab"] as const) {
      expect(pickWorldHit(ray, assets, [], portals, mode)).toEqual({ kind: "asset", id: "boat" });
    }
    boat.visible = false;
    expect(pickWorldHit(ray, assets, [], portals, "press")).toEqual({ kind: "portal", id: "door" });
    expect(pickWorldHit(ray, new Map([["sky", box(9)]]), [], portals, "press")?.id).toBe("door");
  });

  it("ignores invisible children and hidden originals while preserving the nearest visible placement", () => {
    const proxy = new THREE.Group().add(box(1));
    proxy.visible = false;
    const building = new THREE.Group().add(proxy, box(10));
    const hidden = box(2);
    hidden.visible = false;
    const assets = new Map<string, THREE.Object3D>([["house", building], ["hidden", hidden], ["fox", box(4)]]);
    expect(pickWorldHit(ray, assets, [], new Map(), "tap")?.id).toBe("fox");
    proxy.visible = true;
    expect(pickWorldHit(ray, assets, [], new Map(), "tap")?.id).toBe("house");
  });

  it("distinguishes model instances from pooled placements and vacated slots", () => {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 2);
    mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -2));
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, -4));
    const root = new THREE.Group().add(mesh);
    const assets = new Map([["tree", root]]);
    expect(pickWorldHit(ray, assets, [], new Map(), "tap")?.id).toBe("tree");
    const pool = { instanced: [mesh], slotToThing: new Map([[1, "copy"]]) };
    expect(pickWorldHit(ray, new Map(), [pool], new Map(), "tap")?.id).toBe("copy");
    pool.slotToThing.clear();
    expect(pickWorldHit(ray, new Map(), [pool], new Map(), "tap")).toBeNull();
  });

  it("skips expensive picking for an ordinary press away from portals", () => {
    const mesh = box(3);
    mesh.raycast = () => { throw new Error("unexpected pick"); };
    expect(pickWorldHit(ray, new Map([["asset", mesh]]), [], new Map(), "press")).toBeNull();
  });
});
