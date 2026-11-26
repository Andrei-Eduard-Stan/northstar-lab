// One lab per browser tab: the engine, the C:\Lab workspace and the console
// session are module singletons shared by every page, so a change made in the
// directory, the console, the service desk or Lab Control shows up everywhere.

import { useSyncExternalStore } from "react";
import { LabEngine } from "@/lab/engine";
import { PERSONAS, type PersonaId } from "@/lab/permissions";
import { APP_STORAGE_PREFIX, createBrowserStorage } from "@/lab/storage";
import type { World } from "@/lab/types";
import { WorkspaceStore } from "@/lab/workspace";
import { PsSession } from "@/ps/session";

const PERSONA_KEY = `${APP_STORAGE_PREFIX}:persona`;

function readPersona(): PersonaId {
  try {
    const value = globalThis.localStorage?.getItem(PERSONA_KEY);
    if (value && PERSONAS.some((p) => p.id === value)) return value as PersonaId;
  } catch {
    // Storage unavailable: start as the IT Support Analyst.
  }
  return "support";
}

export const labStorage = createBrowserStorage();
export const engine = new LabEngine({ storage: labStorage, personaId: readPersona() });
export const workspace = new WorkspaceStore(labStorage);
export const session = new PsSession({
  engine,
  workspace,
  history: labStorage.loadHistory(),
  onHistory: (lines) => labStorage.saveHistory(lines),
});

session.note("Northstar Labs PowerShell: a PowerShell language subset running in the Northstar interpreter. Type Get-Help for help or Get-Command to list commands.");

export function setPersona(id: PersonaId) {
  engine.setPersona(id);
  session.interp.refreshIdentity();
  try {
    globalThis.localStorage?.setItem(PERSONA_KEY, id);
  } catch {
    // The persona still applies for this tab.
  }
}

// Starting an exercise (here or with Start-LabExercise) switches persona in the
// engine: keep the console's identity and the saved choice in step.
let savedPersona = engine.personaId;
engine.subscribe(() => {
  if (engine.personaId === savedPersona) return;
  savedPersona = engine.personaId;
  session.interp.refreshIdentity();
  try {
    globalThis.localStorage?.setItem(PERSONA_KEY, savedPersona);
  } catch {
    // The persona still applies for this tab.
  }
});

// Another tab saved the lab or the C:\Lab files: reload before the next write.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    const key = event.key;
    if (key === null || key.startsWith(labStorage.recordsKey)) {
      if (engine.syncFromStorage()) session.interp.refreshIdentity();
    }
    if (key === null || key === labStorage.workspaceKey) workspace.reload();
  });
}

const labVersion = () => engine.changeVersion;

/** Re-renders on every lab change (including persona switches). */
export function useWorld(): World {
  useSyncExternalStore(engine.subscribe, labVersion);
  return engine.world;
}

export function useWorkspaceVersion(): number {
  return useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
}

export function useSessionVersion(): number {
  return useSyncExternalStore(session.subscribe, session.getSnapshot);
}
