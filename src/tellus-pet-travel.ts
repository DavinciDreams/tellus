import { isWorldGeneratedThing, type WorldGeneratedThing } from "./world-protocol";
import type { Vec3 } from "./tellus-types";

type Ownership = { ownerUserId?: string; petOwnerId?: string };

export function mayAdopt(thing: Ownership, owner: string): boolean {
  return !!owner && (!thing.ownerUserId || thing.ownerUserId === owner) &&
    (!thing.petOwnerId || thing.petOwnerId === owner);
}

export function ownPet(thing: Ownership, owner: string): boolean {
  return thing.petOwnerId === owner && mayAdopt(thing, owner);
}

// Place a distant returning companion in view, with space to run up to its owner.
export function greetingPoint(origin: Vec3, yaw: number, index: number, indoors: boolean): Vec3 {
  const angle = yaw + (index % 2 ? -1 : 1) * (0.24 + (index % 6) * 0.045);
  const distance = indoors ? 2.4 : 9 + index % 3;
  return { x: origin.x + Math.sin(angle) * distance, y: origin.y, z: origin.z + Math.cos(angle) * distance };
}

type TravelOptions = {
  owner: string;
  visitorId: string;
  world: string;
  backend: string;
  current: () => boolean;
  arrival: (index: number) => Vec3;
  accept: (pet: WorldGeneratedThing) => void;
  url: (world: string, route: "state" | "action") => string;
};

type MoveAction =
  | { type: "generated.upsert"; thing: WorldGeneratedThing; requireMissing: true }
  | { type: "generated.delete"; id: string; expectedPetOwnerId: string; expectedUpdatedAt: string };

type PetState = { generated: WorldGeneratedThing[]; portals?: { anchorThingId?: string }[] };
const sessionLocators = new Map<string, Set<string>>();
const transfers = new Map<string, Promise<void>>();

// Keep only source world names, never a second copy of a pet that could
// resurrect an unpet/deleted animal or overwrite another player's object.
export function createPetTravel(options: TravelOptions) {
  const { owner, world, backend, current } = options;
  const key = "tellus.petWorlds.v1." + JSON.stringify([backend, owner]);
  const sources = sessionLocators.get(key) ?? new Set<string>();
  sessionLocators.set(key, sources);
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string" && id) sources.add(id);
  } catch { /* In-memory travel still works without storage. */ }

  const record = (id: string, present: boolean) => {
    if (sources.has(id) === present) return;
    if (present) sources.add(id);
    else sources.delete(id);
    try { localStorage.setItem(key, JSON.stringify([...sources])); } catch { /* Session only. */ }
  };

  const read = async (id: string): Promise<PetState> => {
    if (!current()) throw new Error("World changed");
    if (!backend) {
      const data = JSON.parse(localStorage.getItem("tellus.generated." + id) ?? "[]");
      const generated = Array.isArray(data) ? data : data.generated;
      if (!Array.isArray(generated)) throw new Error("Invalid placements");
      return { generated };
    }
    const response = await fetch(options.url(id, "state"), { cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("World unavailable");
    const state = await response.json();
    if (state.type !== "world.snapshot" || state.worldId !== id || !Array.isArray(state.generated)) {
      throw new Error("Unconfirmed world");
    }
    return state;
  };

  const write = async (id: string, action: MoveAction) => {
    if (!current()) throw new Error("World changed");
    if (backend) {
      const response = await fetch(options.url(id, "action"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...action, visitorId: options.visitorId }), signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error("Transfer unavailable");
      const patch = await response.json();
      return action.type === "generated.delete"
        ? patch.type === "generated.deleted" && patch.id === action.id
        : patch.type === "generated.updated" && patch.thing?.id === action.thing.id && ownPet(patch.thing, owner);
    }
    const storageKey = "tellus.generated." + id;
    const state = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    const items: WorldGeneratedThing[] = Array.isArray(state) ? state : state.generated;
    if (action.type === "generated.upsert") {
      if (items.some(item => item.id === action.thing.id)) return false;
      items.push(action.thing);
    } else {
      const i = items.findIndex(item => item.id === action.id && ownPet(item, owner) &&
        item.updatedAt === action.expectedUpdatedAt);
      if (i < 0) return false;
      items.splice(i, 1);
    }
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), generated: items }));
    return true;
  };

  const transfer = async (source: string) => {
    const home = await read(source);
    const pets = home.generated.filter(item => isWorldGeneratedThing(item) && ownPet(item, owner));
    if (!pets.length) { record(source, false); return; }
    let unresolved = pets.length;
    for (const [index, pet] of pets.entries()) {
      if (home.portals?.some(p => p.anchorThingId === pet.id) ||
          pet.generationStatus === "generating" || pet.generationStatus === "queued") continue;
      const arrival = await read(world);
      const existing = arrival.generated.find(item => item.id === pet.id);
      // A resumed transfer may already have an acknowledged copy in the destination.
      const matches = (item: WorldGeneratedThing | undefined): item is WorldGeneratedThing =>
        isWorldGeneratedThing(item) && ownPet(item, owner) && item.id === pet.id &&
        item.kind === pet.kind && item.prompt === pet.prompt && item.modelUrl === pet.modelUrl;
      if (existing && !matches(existing)) continue;
      // A rapid second switch can interrupt confirmation after the server
      // commits. Remember that possible destination for reconciliation.
      record(world, true);
      if (!existing && !await write(world, {
        type: "generated.upsert", requireMissing: true,
        thing: { ...pet, position: options.arrival(index), updatedAt: new Date().toISOString() },
      })) continue;
      const confirmed = (await read(world)).generated.find(item => item.id === pet.id);
      if (!matches(confirmed)) continue;
      if (!current()) return;
      options.accept(confirmed);
      // Older servers ignore conditional writes. Re-read the stamp and anchor
      // before deleting, and leave the source intact on any unconfirmed reply.
      const latest = await read(source);
      const original = latest.generated.find(item => item.id === pet.id);
      if (!matches(original) || original.updatedAt !== pet.updatedAt ||
          latest.portals?.some(p => p.anchorThingId === pet.id)) continue;
      if (await write(source, {
        type: "generated.delete", id: pet.id, expectedPetOwnerId: owner, expectedUpdatedAt: pet.updatedAt,
      })) unresolved--;
    }
    if (!unresolved) record(source, false);
  };

  let busy = false;
  return {
    remember: () => record(world, true),
    async reunite() {
      if (busy || !current()) return;
      busy = true;
      const previous = transfers.get(key);
      const task = (async () => {
        // Let an older scene finish any in-flight write before scanning its world.
        await previous;
        for (const source of [...sources]) {
          if (source === world || !current()) continue;
          try { await transfer(source); } catch { /* Retry this source on the next connection. */ }
        }
      })();
      transfers.set(key, task);
      try { await task; }
      finally {
        if (transfers.get(key) === task) transfers.delete(key);
        busy = false;
      }
    },
  };
}
