// Browser persistence for the lab: versioned payloads in localStorage, with
// every read and write guarded. Invalid saved data is reported, never
// overwritten implicitly.

import type { World } from "./types";
import { WORLD_SCHEMA } from "./types";
import { upgradeWorld } from "./upgrade";

export const APP_STORAGE_PREFIX = "aether:d9f145f2-167c-4393-aee2-b108728120fb";

export interface Snapshot {
  id: string;
  name: string;
  createdAt: string;
  labTime: string;
  seed: number;
  counts: { users: number; groups: number; computers: number; audit: number };
  bytes: number;
  world: World;
}

export interface WorkspaceFile {
  name: string;
  content: string;
  modified: string;
}

export type LoadResult<T> =
  | { status: "empty" }
  | { status: "ok"; value: T; rev: number }
  | { status: "invalid"; error: string }
  | { status: "unavailable"; error: string };

export type SaveResult = { ok: true } | { ok: false; error: string };

export interface LabStorage {
  readRev(): number | null;
  loadWorld(): LoadResult<World>;
  saveWorld(world: World, rev: number): SaveResult;
  loadSnapshots(): LoadResult<Snapshot[]>;
  saveSnapshots(items: Snapshot[]): SaveResult;
  loadWorkspace(): LoadResult<WorkspaceFile[]>;
  /** `starters` records which starter files the workspace has seen (returned as `rev` when loading). */
  saveWorkspace(files: WorkspaceFile[], starters?: number): SaveResult;
  loadHistory(): string[];
  saveHistory(lines: string[]): void;
  readonly recordsKey: string;
  readonly workspaceKey: string;
}

interface KeyValue {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Shape check plus migration hook. Unversioned payloads are read as schema 1. */
export function validateWorld(value: unknown): World | null {
  if (!isObject(value)) return null;
  const schema = typeof value.schema === "number" ? value.schema : 1;
  if (schema > WORLD_SCHEMA) return null;
  const required = ["containers", "users", "groups", "computers", "shares", "tickets"];
  if (!required.every((k) => isObject(value[k]))) return null;
  if (!Array.isArray(value.audit) || !isObject(value.domain) || !isObject(value.policy)) return null;
  if (typeof (value.domain as Record<string, unknown>).dn !== "string") return null;
  const world = value as unknown as World;
  const clockOffsetMs = typeof world.clockOffsetMs === "number" ? world.clockOffsetMs : 0;
  return upgradeWorld(
    {
      ...world,
      schema: WORLD_SCHEMA,
      auditTrimmed: typeof world.auditTrimmed === "number" ? world.auditTrimmed : 0,
      clockOffsetMs,
    },
    Date.now() + clockOffsetMs,
  );
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "QuotaExceededError" || /quota/i.test(error.message)) {
      return "Browser storage is full. Delete a snapshot or reset the lab to free space.";
    }
    return error.message;
  }
  return String(error);
}

function createStorage(kv: KeyValue | null, prefix: string): LabStorage {
  const keys = {
    records: `${prefix}:records`,
    rev: `${prefix}:records:rev`,
    snapshots: `${prefix}:snapshots`,
    workspace: `${prefix}:workspace`,
    history: `${prefix}:history`,
  };
  const read = (key: string): { ok: true; text: string | null } | { ok: false; error: string } => {
    if (!kv) return { ok: false, error: "Browser storage is not available." };
    try {
      return { ok: true, text: kv.get(key) };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  };
  const write = (key: string, text: string): SaveResult => {
    if (!kv) return { ok: false, error: "Browser storage is not available." };
    try {
      kv.set(key, text);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  };
  const parse = (text: string): unknown => JSON.parse(text);

  return {
    recordsKey: keys.records,
    workspaceKey: keys.workspace,
    readRev() {
      const r = read(keys.rev);
      if (!r.ok || r.text === null) return null;
      const n = Number(r.text);
      return Number.isFinite(n) ? n : null;
    },
    loadWorld() {
      const r = read(keys.records);
      if (!r.ok) return { status: "unavailable", error: r.error };
      if (r.text === null) return { status: "empty" };
      try {
        const payload = parse(r.text);
        const worldValue = isObject(payload) && "world" in payload ? payload.world : payload;
        const world = validateWorld(worldValue);
        if (!world) return { status: "invalid", error: "The saved lab doesn't match the expected format." };
        const rev = isObject(payload) && typeof payload.rev === "number" ? payload.rev : 0;
        return { status: "ok", value: world, rev };
      } catch {
        return { status: "invalid", error: "The saved lab couldn't be read." };
      }
    },
    saveWorld(world, rev) {
      const saved = write(keys.records, JSON.stringify({ schema: WORLD_SCHEMA, rev, savedAt: new Date().toISOString(), world }));
      if (!saved.ok) return saved;
      return write(keys.rev, String(rev));
    },
    loadSnapshots() {
      const r = read(keys.snapshots);
      if (!r.ok) return { status: "unavailable", error: r.error };
      if (r.text === null) return { status: "empty" };
      try {
        const payload = parse(r.text);
        const items = isObject(payload) && Array.isArray(payload.items) ? payload.items : Array.isArray(payload) ? payload : null;
        if (!items) return { status: "invalid", error: "Saved snapshots couldn't be read." };
        const valid: Snapshot[] = [];
        for (const item of items) {
          if (!isObject(item) || typeof item.id !== "string" || typeof item.name !== "string") continue;
          const world = validateWorld(item.world);
          if (world) valid.push({ ...(item as unknown as Snapshot), world });
        }
        return { status: "ok", value: valid, rev: 0 };
      } catch {
        return { status: "invalid", error: "Saved snapshots couldn't be read." };
      }
    },
    saveSnapshots(items) {
      return write(keys.snapshots, JSON.stringify({ schema: 1, items }));
    },
    loadWorkspace() {
      const r = read(keys.workspace);
      if (!r.ok) return { status: "unavailable", error: r.error };
      if (r.text === null) return { status: "empty" };
      try {
        const payload = parse(r.text);
        const files = isObject(payload) && Array.isArray(payload.files) ? payload.files : null;
        if (!files) return { status: "invalid", error: "Saved scripts couldn't be read." };
        const valid = files.filter(
          (f): f is WorkspaceFile => isObject(f) && typeof f.name === "string" && typeof f.content === "string",
        );
        return {
          status: "ok",
          value: valid.map((f) => ({ name: f.name, content: f.content, modified: typeof f.modified === "string" ? f.modified : new Date().toISOString() })),
          rev: isObject(payload) && typeof payload.starters === "number" ? payload.starters : 1,
        };
      } catch {
        return { status: "invalid", error: "Saved scripts couldn't be read." };
      }
    },
    saveWorkspace(files, starters) {
      return write(keys.workspace, JSON.stringify({ schema: 1, starters: starters ?? 1, files }));
    },
    loadHistory() {
      const r = read(keys.history);
      if (!r.ok || r.text === null) return [];
      try {
        const payload = parse(r.text);
        return isObject(payload) && Array.isArray(payload.lines) ? payload.lines.filter((l): l is string => typeof l === "string") : [];
      } catch {
        return [];
      }
    },
    saveHistory(lines) {
      write(keys.history, JSON.stringify({ schema: 1, lines }));
    },
  };
}

export function createBrowserStorage(prefix = APP_STORAGE_PREFIX): LabStorage {
  let kv: KeyValue | null = null;
  try {
    const ls = globalThis.localStorage;
    if (ls) kv = { get: (k) => ls.getItem(k), set: (k, v) => ls.setItem(k, v) };
  } catch {
    kv = null;
  }
  return createStorage(kv, prefix);
}

export function createMemoryStorage(prefix = "test", limitBytes = Number.POSITIVE_INFINITY): LabStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const kv: KeyValue = {
    get: (k) => data.get(k) ?? null,
    set: (k, v) => {
      const total = [...data.entries()].reduce((n, [key, val]) => n + (key === k ? 0 : val.length), 0) + v.length;
      if (total > limitBytes) {
        const error = new Error("The quota has been exceeded.");
        error.name = "QuotaExceededError";
        throw error;
      }
      data.set(k, v);
    },
  };
  return Object.assign(createStorage(kv, prefix), { data });
}
