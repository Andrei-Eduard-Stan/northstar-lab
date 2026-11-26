// Upgrades worlds saved by earlier versions in place of rejecting them.
// Schema 1 (directory only) gains the infrastructure layer and its scenarios;
// schema 1 or 2 gains the hybrid identity and Azure layers and the cloud
// scenarios; schema 1 to 3 gains endpoint management and its scenarios; schema
// 1 to 4 gains the automation workbench (HR events, scheduled tasks); schema 1
// to 5 gains learning state and the advanced troubleshooting tickets. The
// saved directory, tickets and history are kept.

import { addAutomation } from "./automation-baseline";
import { addHybrid } from "./cloud-baseline";
import { invalidateIndex } from "./directory";
import { addEndpoints } from "./endpoint-baseline";
import { addInfrastructure } from "./infra-baseline";
import { ADVANCED_SCENARIOS, CLOUD_SCENARIOS, ENDPOINT_SCENARIOS, INFRA_SCENARIOS, scenarioById } from "./scenarios";
import type { World } from "./types";
import { WORLD_SCHEMA } from "./types";

const upgraded = new WeakSet<World>();

/** True when the world was upgraded on load and hasn't been saved in the new shape yet. */
export function wasUpgraded(world: World): boolean {
  return upgraded.has(world);
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasInfrastructure(world: World): boolean {
  return Array.isArray(world.subnets) && isObj(world.hosts) && Array.isArray(world.dnsRecords) && Array.isArray(world.dnsZones) && Array.isArray(world.events);
}

function hasHybrid(world: World): boolean {
  const w = world as Partial<World>;
  return isObj(w.entra) && isObj(w.entra.users) && isObj(w.entra.groups) && isObj(w.entra.sync) && Array.isArray(w.entra.signIns) && isObj(w.azure) && isObj(w.azure.resources) && Array.isArray(w.azure.activity);
}

function hasEndpoints(world: World): boolean {
  const e = (world as Partial<World>).endpoints;
  return isObj(e) && isObj(e.devices) && Array.isArray(e.profiles) && Array.isArray(e.apps) && Array.isArray(e.scripts) && Array.isArray(e.compliancePolicies) && Array.isArray(e.roleAssignments);
}

function hasAutomation(world: World): boolean {
  const a = (world as Partial<World>).automation;
  return isObj(a) && Array.isArray(a.hrEvents) && Array.isArray(a.tasks);
}

function plant(draft: World, ids: string[], nowMs: number): void {
  for (const id of ids) {
    const scenario = scenarioById(id);
    if (!scenario || draft.tickets[scenario.ticketId]) continue;
    try {
      scenario.setup(draft, nowMs);
    } catch {
      // Something the scenario needs was deleted in this lab; the ticket is skipped until a reset.
    }
  }
}

export function upgradeWorld(world: World, nowMs: number): World {
  const needInfra = !hasInfrastructure(world);
  const needHybrid = !hasHybrid(world);
  const needEndpoints = !hasEndpoints(world);
  const needAutomation = !hasAutomation(world);
  const needLearning = !isObj((world as Partial<World>).learning);
  const needAdvanced = !needHybrid && ADVANCED_SCENARIOS.some((id) => !world.tickets[scenarioById(id)?.ticketId ?? ""]);
  if (!needInfra && !needHybrid && !needEndpoints && !needAutomation && !needLearning && !needAdvanced) return { ...world, schema: WORLD_SCHEMA, eventSeq: typeof world.eventSeq === "number" ? world.eventSeq : world.events.length };
  const draft: World = {
    ...world,
    schema: WORLD_SCHEMA,
    containers: { ...world.containers },
    users: { ...world.users },
    groups: { ...world.groups },
    computers: { ...world.computers },
    tickets: { ...world.tickets },
    audit: world.audit.slice(),
    hosts: needInfra ? {} : { ...world.hosts },
    dnsRecords: needInfra ? [] : world.dnsRecords.slice(),
    events: needInfra ? [] : world.events.slice(),
    eventSeq: needInfra ? 0 : typeof world.eventSeq === "number" ? world.eventSeq : world.events.length,
    entra: needHybrid ? world.entra : { ...world.entra },
  } as World;
  if (needInfra) {
    addInfrastructure(draft, nowMs);
    plant(draft, INFRA_SCENARIOS, nowMs);
  }
  if (needHybrid) {
    invalidateIndex(draft);
    addHybrid(draft, nowMs);
    plant(draft, CLOUD_SCENARIOS, nowMs);
  }
  if (needEndpoints) {
    invalidateIndex(draft);
    addEndpoints(draft, nowMs);
    plant(draft, ENDPOINT_SCENARIOS, nowMs);
  }
  if (needAutomation) {
    invalidateIndex(draft);
    addAutomation(draft, nowMs);
  }
  if (needLearning) draft.learning = { active: null, attempts: [] };
  if (needAdvanced || needHybrid) {
    invalidateIndex(draft);
    draft.entra = { ...draft.entra };
    plant(draft, ADVANCED_SCENARIOS, nowMs);
  }
  invalidateIndex(draft);
  upgraded.add(draft);
  return draft;
}
