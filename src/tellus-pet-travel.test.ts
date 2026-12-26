import { afterEach, describe, expect, it, vi } from "vitest";
import { createPetTravel, greetingPoint, mayAdopt, ownPet } from "./tellus-pet-travel";
import type { WorldGeneratedThing } from "./world-protocol";

afterEach(() => { vi.unstubAllGlobals(); });

let account = 0;
function fixture() {
  const owner = "player-" + ++account;
  const pet: WorldGeneratedThing = {
    id: "dog", prompt: "Spaniel", kind: "animal", creatorId: "visitor", ownerUserId: owner,
    petOwnerId: owner, position: { x: 802, y: 4, z: 530 }, rotationY: 0, scale: 2,
    color: 0xffffff, updatedAt: "2026-01-01T00:00:00Z", modelUrl: "/dog.glb",
  };
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  const worlds: Record<string, WorldGeneratedThing[]> = { main: [pet], inside: [], beach: [] };
  const portals: { anchorThingId: string }[] = [];
  const actions: { world: string; type: string }[] = [];
  const accepted: WorldGeneratedThing[] = [];
  const network = {
    reject: false, loseWrite: false, failDelete: false, afterWrite: () => {},
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const [world, path] = url.split("/");
    if (path === "state") {
      return Response.json({ type: "world.snapshot", worldId: world, generated: worlds[world], portals });
    }
    const action = JSON.parse(String(init.body));
    actions.push({ world, ...action });
    if (action.type === "generated.upsert") {
      if (network.reject) return Response.json({ type: "action.rejected" });
      if (!network.loseWrite) worlds[world].push(action.thing);
      network.afterWrite();
      return Response.json({ type: "generated.updated", thing: action.thing });
    }
    if (network.failDelete) throw new Error("Connection closed");
    worlds[world] = worlds[world].filter(item => item.id !== action.id);
    return Response.json({ type: "generated.deleted", id: action.id });
  });
  let page = 0;
  const visit = (world: string, user = owner, backend = "server", current = () => true) =>
    createPetTravel({
      owner: user, visitorId: "visitor-" + ++page, backend, world, current,
      arrival: () => ({ x: 3, y: 0, z: 1 }),
      url: (id, route) => id + "/" + route,
      accept: item => accepted.push(item),
    });
  visit("main").remember();
  return { visit, owner, pet, worlds, actions, accepted, network, portals, storage };
}

describe("pet travel", () => {
  it("keeps one stable companion across a portal, menu switch and a fresh visit", async () => {
    const { visit, owner, pet, worlds, actions, accepted } = fixture();
    for (const target of ["inside", "beach", "main"]) {
      const next = visit(target);
      await Promise.all([next.reunite(), next.reunite()]);
      await next.reunite();
      expect(Object.values(worlds).flat()).toHaveLength(1);
      expect(worlds[target][0]).toMatchObject({ id: pet.id, modelUrl: pet.modelUrl, petOwnerId: owner });
    }
    expect(accepted).toHaveLength(3);
    expect(actions).toHaveLength(6);
    expect(actions[0]).toMatchObject({ world: "inside", visitorId: "visitor-2", requireMissing: true });
    expect(actions[1]).toMatchObject({ world: "main", expectedPetOwnerId: owner, expectedUpdatedAt: pet.updatedAt });
  });

  it.each(["reject", "loseWrite"] as const)("retains the source if the destination fails (%s)", async failure => {
    const { visit, network, worlds, pet, accepted, actions } = fixture();
    network[failure] = true;
    await visit("inside").reunite();
    expect(worlds.main).toEqual([pet]);
    expect(accepted).toEqual([]);
    expect(actions).toHaveLength(1);
  });

  it("reconciles interrupted deletion without sending a second placement", async () => {
    const { visit, network, worlds, actions } = fixture();
    network.failDelete = true;
    await visit("inside").reunite();
    expect(worlds.main).toHaveLength(1);
    network.failDelete = false;
    await visit("inside").reunite();
    expect(worlds.main).toHaveLength(0);
    expect(worlds.inside).toHaveLength(1);
    expect(actions.filter(a => a.type === "generated.upsert")).toHaveLength(1);
  });

  it("restores a different starting world after a page reload without caching model data", async () => {
    const { owner, accepted, storage, worlds } = fixture();
    expect([...storage.values()]).toEqual(['["main"]']);
    vi.resetModules();
    const reloaded = await import("./tellus-pet-travel");
    await reloaded.createPetTravel({
      owner, visitorId: "new-page", backend: "server", world: "beach", current: () => true,
      arrival: () => ({ x: 5, y: 0, z: 3 }), url: (id, route) => id + "/" + route,
      accept: item => accepted.push(item),
    }).reunite();
    expect(accepted).toHaveLength(1);
    expect(worlds.main).toEqual([]);
    expect([...storage.values()]).toEqual(['["beach"]']);
  });

  it("rechecks the source stamp before removing the old placement", async () => {
    const { visit, pet, network, actions } = fixture();
    network.afterWrite = () => { pet.updatedAt = "changed"; };
    await visit("inside").reunite();
    expect(actions.map(a => a.type)).toEqual(["generated.upsert"]);
  });

  it("reconciles both sources if the player changes worlds during placement", async () => {
    const { visit, network, worlds, owner, accepted } = fixture();
    let here = true;
    let next: Promise<void> | undefined;
    network.afterWrite = () => {
      network.afterWrite = () => {};
      here = false;
      next = visit("beach").reunite();
    };
    await visit("inside", owner, "server", () => here).reunite();
    await next;
    expect(worlds.main).toHaveLength(0);
    expect(worlds.inside).toHaveLength(0);
    expect(worlds.beach).toHaveLength(1);
    expect(accepted.every(p => p.id === "dog")).toBe(true);
  });

  it("does not adopt another player's object, follow a guest alias, or overwrite a collision", async () => {
    const { visit, pet, owner, worlds, actions } = fixture();
    expect(mayAdopt({ ownerUserId: "foreign" }, owner)).toBe(false);
    expect(mayAdopt({ petOwnerId: "foreign" }, owner)).toBe(false);
    expect(ownPet({ ...pet, ownerUserId: "foreign" }, owner)).toBe(false);
    expect(ownPet({}, "")).toBe(false);
    await visit("inside", "visitor-1").reunite();
    worlds.inside.push({ ...pet, ownerUserId: "foreign", petOwnerId: "foreign" });
    await visit("inside").reunite();
    expect(actions).toEqual([]);
  });

  it("leaves a portal anchor in place and never revives a released or deleted pet", async () => {
    const { visit, pet, portals, worlds, actions } = fixture();
    portals.push({ anchorThingId: pet.id });
    await visit("inside").reunite();
    portals.pop();
    pet.petOwnerId = "";
    await visit("inside").reunite();
    visit("main").remember();
    worlds.main.length = 0;
    await visit("inside").reunite();
    expect(actions).toEqual([]);
  });

  it("works offline with persisted placements scoped to the local world", async () => {
    const { visit, owner, storage, pet } = fixture();
    storage.set("tellus.generated.main", JSON.stringify({ version: 1, generated: [pet] }));
    visit("main", owner, "").remember();
    await visit("inside", owner, "").reunite();
    expect(JSON.parse(storage.get("tellus.generated.main")!).generated).toHaveLength(0);
    expect(JSON.parse(storage.get("tellus.generated.inside")!).generated[0]).toMatchObject({ id: "dog" });
    expect(storage.get("tellus.generated.beach")).toBeUndefined();
  });

  it("starts a greeting in front of the owner and closer indoors", () => {
    const origin = { x: 30, y: 2, z: 100 };
    const outdoors = greetingPoint(origin, 0, 0, false);
    const indoors = greetingPoint(origin, Math.PI / 2, 0, true);
    expect(outdoors.z).toBeGreaterThan(108);
    expect(indoors.x).toBeGreaterThan(32);
    expect(indoors.x).toBeLessThan(33);
    expect(indoors.y).toEqual(origin.y);
  });
});
