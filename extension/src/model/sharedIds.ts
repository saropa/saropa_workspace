// Finds shortcuts that share an id (a hand-copied project file) and rewrites ids in
// the stored data. Works on the data exactly as parsed, not on the normalized model, so
// a field this version does not know survives the write. No file IO here.

/** One stored place that holds shortcuts: the global list, or one folder's file. */
export interface IdContainer {
  /** Position-independent name for reporting a failed write. */
  readonly where: string;
  readonly global: boolean;
  /** The shortcut lists inside it: a file's active list plus one per inactive set. */
  readonly lists: readonly IdList[];
}

/** One list of shortcuts within a container; `set` names an inactive set. */
export interface IdList {
  readonly pins: readonly unknown[];
  readonly set?: string;
}

// The fields of a stored shortcut that are read or written here; everything else is
// carried untouched.
interface RawPin {
  id: string;
  path?: unknown;
  label?: unknown;
  order?: unknown;
  exec?: { dependsOn?: unknown };
  triggers?: unknown;
  action?: { members?: unknown };
}

/** One appearance of an id. */
export interface Occurrence {
  readonly container: IdContainer;
  readonly list: IdList;
  readonly pin: { id: string; path?: unknown; label?: unknown; order?: unknown };
}

// A stored entry that can be treated as a shortcut; a hand edit can leave anything here.
function isPin(value: unknown): value is RawPin {
  return !!value && typeof value === "object" && typeof (value as RawPin).id === "string";
}

// Every shortcut-shaped entry of a list.
function pinsOf(list: IdList): RawPin[] {
  return list.pins.filter(isPin);
}

// Which occurrence a lookup by id returns today: an active project shortcut before a
// global one, each lowest `order` first, then as found. An inactive set is never looked
// up, so it comes last.
function lookupRank(o: Occurrence): number {
  if (o.list.set !== undefined) {
    return 2;
  }
  return o.container.global ? 1 : 0;
}

// Mirrors the store's sort, where a missing order compares as equal.
function lookupOrder(a: Occurrence, b: Occurrence): number {
  return lookupRank(a) - lookupRank(b) || Number(a.pin.order) - Number(b.pin.order) || 0;
}

/**
 * Every id used more than once, with its occurrences ordered so the first is the one
 * that keeps it. Containers are given project folders first, in workspace order.
 */
export function sharedIds(containers: readonly IdContainer[]): Map<string, Occurrence[]> {
  const byId = new Map<string, Occurrence[]>();
  for (const container of containers) {
    for (const list of container.lists) {
      for (const pin of pinsOf(list)) {
        const seen = byId.get(pin.id) ?? [];
        seen.push({ container, list, pin });
        byId.set(pin.id, seen);
      }
    }
  }
  const shared = new Map<string, Occurrence[]>();
  for (const [id, seen] of byId) {
    if (seen.length > 1) {
      shared.set(id, seen.sort(lookupOrder));
    }
  }
  return shared;
}

// Repoints one object's id-valued field when the map names its current value.
function remapField(holder: unknown, key: string, ids: ReadonlyMap<string, string>): boolean {
  const bag = holder as Record<string, unknown> | undefined | null;
  const current = bag?.[key];
  const next = typeof current === "string" ? ids.get(current) : undefined;
  if (!bag || next === undefined) {
    return false;
  }
  bag[key] = next;
  return true;
}

// The places one shortcut refers to another by id: a chain trigger, a run prerequisite
// and a routine member. Returns whether anything changed.
function remapReferences(pin: RawPin, ids: ReadonlyMap<string, string>): boolean {
  const triggers = Array.isArray(pin.triggers) ? pin.triggers : [];
  const members = Array.isArray(pin.action?.members) ? pin.action.members : [];
  const changes = [
    ...triggers.map((t) => remapField(t, "pinId", ids)),
    remapField(pin.exec, "dependsOn", ids),
    ...members.map((m) => remapField(m, "pinId", ids)),
  ];
  return changes.includes(true);
}

/** One shortcut given a new id. */
export interface IdChange {
  readonly occurrence: Occurrence;
  readonly oldId: string;
  readonly newId: string;
}

/**
 * Gives every occurrence but the keeper a new id, editing the data in place.
 *
 * A reference (trigger, prerequisite, routine member) stays on the old id, so it keeps
 * following the keeper, with one exception: when it sits in the same list as a renamed
 * copy and that list does not hold the keeper, it was written about the copy beside it
 * and follows that copy. References kept outside the files (run history, remembered
 * prompts, branch bindings, boot sequence) are keyed by id and so stay with the keeper.
 */
export function assignNewIds(
  shared: ReadonlyMap<string, readonly Occurrence[]>,
  newId: () => string
): IdChange[] {
  const changes: IdChange[] = [];
  // Per list, which old ids its own references should now follow.
  const local = new Map<IdList, Map<string, string>>();
  for (const [oldId, [keeper, ...copies]] of shared) {
    for (const occurrence of copies) {
      const next = newId();
      occurrence.pin.id = next;
      changes.push({ occurrence, oldId, newId: next });
      const map = local.get(occurrence.list) ?? new Map<string, string>();
      // With several copies in one list, its references follow the first.
      if (occurrence.list !== keeper.list && !map.has(oldId)) {
        map.set(oldId, next);
        local.set(occurrence.list, map);
      }
    }
  }
  for (const [list, ids] of local) {
    for (const pin of pinsOf(list)) {
      remapReferences(pin, ids);
    }
  }
  return changes;
}

/** Applies an id map to a container's shortcuts and references; true when it changed. */
export function remapIds(container: IdContainer, ids: ReadonlyMap<string, string>): boolean {
  let changed = false;
  for (const list of container.lists) {
    for (const pin of pinsOf(list)) {
      // Both run: a shortcut can need its own id and a reference changed.
      const own = remapField(pin, "id", ids);
      const refs = remapReferences(pin, ids);
      changed = changed || own || refs;
    }
  }
  return changed;
}
