// Shared fixtures: a deterministic lab (fixed seed and clock) plus a console.

import { LabEngine } from "../src/lab/engine";
import { generateWorld } from "../src/lab/generate";
import type { LabStorage } from "../src/lab/storage";
import { WorkspaceStore } from "../src/lab/workspace";
import { PsSession } from "../src/ps/session";

export const NOW = Date.parse("2026-11-20T16:00:00Z");
export const SEED = 20261116;

export function makeLab(options: { storage?: LabStorage } = {}) {
  const engine = options.storage
    ? new LabEngine({ storage: options.storage, clock: () => NOW, seed: SEED })
    : new LabEngine({ world: generateWorld(SEED, NOW), clock: () => NOW });
  const workspace = new WorkspaceStore(options.storage, () => NOW);
  const session = new PsSession({ engine, workspace });
  return { engine, workspace, session };
}

/** Run console input; returns the text of output lines and of error lines. */
export function ps(session: PsSession, input: string) {
  const before = session.lines.length;
  const summary = session.run(input, { echo: false });
  const lines = session.lines.slice(before);
  return {
    ...summary,
    out: lines.filter((l) => l.kind === "output").map((l) => l.text).filter((t) => t !== ""),
    errors: lines.filter((l) => l.kind === "error").map((l) => l.text),
    host: lines.filter((l) => l.kind === "host").map((l) => l.text),
    text: lines.map((l) => l.text).join("\n"),
  };
}

/** Evaluate and return raw PowerShell output objects. */
export function values(session: PsSession, input: string): unknown[] {
  return session.evaluate(input);
}
