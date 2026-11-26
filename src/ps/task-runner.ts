// Runs scheduled tasks: the task's C:\Lab script in a fresh interpreter, as
// the task's account (the engine switches persona around the call), with the
// console's workspace so reports land in C:\Lab.

import type { LabEngine } from "../lab/engine";
import type { TaskScriptRunner } from "../lab/tasks";
import { ALL_COMMANDS } from "./all-commands";
import { CORE_ALIASES } from "./commands/core";
import { formatOutput } from "./format";
import { Interpreter } from "./interpreter";
import type { Workspace } from "./runtime";
import { errorMessage } from "./runner-common";

export function createTaskRunner(engine: LabEngine, workspace: Workspace): TaskScriptRunner {
  return (task) => {
    if (!workspace.exists(task.script)) {
      return { exitCode: 2, output: "", errors: [`The system cannot find the file specified: C:\\Lab\\${task.script}`] };
    }
    const values: unknown[] = [];
    const lines: string[] = [];
    const errors: string[] = [];
    const flush = () => {
      if (values.length) lines.push(...formatOutput(values.splice(0), 120));
    };
    const interp = new Interpreter({
      engine,
      workspace,
      commands: ALL_COMMANDS,
      aliases: CORE_ALIASES,
      limits: { timeMs: 10_000, maxSteps: 1_000_000 },
      host: {
        line: (line) => {
          if (line.stream === "error") {
            errors.push(errorMessage(line.text));
            return;
          }
          if (line.stream !== "output" && line.stream !== "host" && line.stream !== "warning") return;
          flush();
          lines.push(line.stream === "warning" ? `WARNING: ${line.text}` : line.text);
        },
        output: (value) => values.push(value),
        clear: () => undefined,
      },
    });
    const quoted = `'.\\${task.script.replace(/'/g, "''")}'`;
    const command = /\.py$/i.test(task.script) ? `python ${quoted} ${task.arguments ?? ""}` : `& ${quoted} ${task.arguments ?? ""}`;
    const ok = interp.run(command.trim());
    flush();
    return { exitCode: interp.lastExitCode ?? (ok ? 0 : 1), output: lines.join("\n").trim(), errors };
  };
}
