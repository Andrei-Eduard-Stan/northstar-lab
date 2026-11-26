// Runs Intune scripts (platform scripts and remediations) on a simulated
// device: a fresh interpreter whose commands act on that computer, inside the
// engine's SYSTEM context. The lab engine receives this as an injected
// function, so the lab model never depends on the console.

import type { LabEngine } from "../lab/engine";
import type { DeviceScriptRunner } from "../lab/endpoints";
import { ALL_COMMANDS } from "./all-commands";
import { CORE_ALIASES } from "./commands/core";
import { formatOutput } from "./format";
import { Interpreter } from "./interpreter";
import type { Workspace, WorkspaceFileInfo } from "./runtime";
import { errorMessage } from "./runner-common";

/** A script's own scratch space: device scripts can't see the console's C:\Lab files. */
function scratchWorkspace(): Workspace {
  const files = new Map<string, WorkspaceFileInfo>();
  return {
    list: () => [...files.values()],
    read: (name) => files.get(name.toLowerCase())?.content ?? null,
    write: (name, content) => {
      files.set(name.toLowerCase(), { name, content, modified: new Date().toISOString() });
      return { ok: true };
    },
    remove: (name) => files.delete(name.toLowerCase()),
    exists: (name) => files.has(name.toLowerCase()),
  };
}

export function createDeviceRunner(engine: LabEngine): DeviceScriptRunner {
  return (code, computerName) => {
    const values: unknown[] = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const flush = () => {
      if (values.length) lines.push(...formatOutput(values.splice(0), 120));
    };
    const interp = new Interpreter({
      engine,
      workspace: scratchWorkspace(),
      commands: ALL_COMMANDS,
      aliases: CORE_ALIASES,
      limits: { timeMs: 3000, maxSteps: 200_000 },
      host: {
        line: (line) => {
          if (line.stream === "error") {
            errors.push(errorMessage(line.text));
            return;
          }
          if (line.stream !== "output" && line.stream !== "host") return;
          flush();
          lines.push(line.text);
        },
        output: (value) => values.push(value),
        clear: () => undefined,
      },
    });
    interp.computer = computerName;
    const ok = interp.run(code);
    flush();
    return { exitCode: interp.lastExitCode ?? (ok ? 0 : 1), output: lines.join("\n").trim(), errors };
  };
}
