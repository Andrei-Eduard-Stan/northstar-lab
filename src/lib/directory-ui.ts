// Directory helpers for the UI: container tree order, name suggestions and the
// PowerShell equivalent of each GUI action.

import { containerDnOf, dnOf } from "@/lab/directory";
import type { Container, DirectoryObject, World } from "@/lab/types";
import { psQuote } from "@/lib/lab-format";

export interface ContainerOption {
  id: string;
  name: string;
  depth: number;
  path: string;
  kind: Container["kind"];
}

/** Containers in tree order (domain first, children alphabetical). */
export function containerOptions(world: World): ContainerOption[] {
  const children = new Map<string | null, Container[]>();
  for (const c of Object.values(world.containers)) {
    const list = children.get(c.parentId) ?? [];
    list.push(c);
    children.set(c.parentId, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const out: ContainerOption[] = [];
  const walk = (parentId: string | null, depth: number, trail: string[]) => {
    for (const c of children.get(parentId) ?? []) {
      const path = [...trail, c.name];
      out.push({ id: c.id, name: c.name, depth, path: path.join(" › "), kind: c.kind });
      walk(c.id, depth + 1, c.kind === "domain" ? [] : path);
    }
  };
  walk(null, 0, []);
  return out;
}

export function childrenByParent(world: World): Map<string | null, Container[]> {
  const map = new Map<string | null, Container[]>();
  for (const c of Object.values(world.containers)) {
    const list = map.get(c.parentId) ?? [];
    list.push(c);
    map.set(c.parentId, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return map;
}

export function ancestorsOf(world: World, containerId: string): string[] {
  const out: string[] = [];
  let current = world.containers[containerId];
  while (current?.parentId) {
    out.push(current.parentId);
    current = world.containers[current.parentId];
  }
  return out;
}

/** First initial + surname, lower case, unique in the domain (amorgan, amorgan2…). */
export function suggestSam(world: World, givenName: string, surname: string): string {
  const clean = (value: string) => value.normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase();
  const base = `${clean(givenName).slice(0, 1)}${clean(surname)}`.slice(0, 18);
  if (!base) return "";
  const taken = new Set(Object.values(world.users).map((u) => u.sam.toLowerCase()));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i += 1) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
  return base;
}

export function suggestMail(givenName: string, surname: string, domain: string): string {
  const clean = (value: string) => value.normalize("NFD").replace(/[^A-Za-z-]/g, "").toLowerCase();
  const local = [clean(givenName), clean(surname)].filter(Boolean).join(".");
  return local ? `${local}@${domain}` : "";
}

const NOUN: Record<DirectoryObject["kind"], string> = { user: "ADUser", group: "ADGroup", computer: "ADComputer" };

export function psNoun(obj: DirectoryObject): string {
  return NOUN[obj.kind];
}

export function psIdentity(obj: DirectoryObject): string {
  return psQuote(obj.kind === "computer" ? obj.cn : obj.sam);
}

export function psDn(world: World, id: string): string {
  return psQuote(dnOf(world, id));
}

export function psContainerDn(world: World, containerId: string): string {
  return psQuote(containerDnOf(world, containerId));
}
