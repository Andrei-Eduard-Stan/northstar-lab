// Run a Python script against the lab: C:\Lab is the working directory, the
// northstar module talks to the simulated Graph as the acting persona, and
// output is delivered line by line like a console program's stdout/stderr.

import type { LabEngine } from "../lab/engine";
import type { AuditSource } from "../lab/types";
import { Interp, type PyHost } from "./interp";
import { northstarModule } from "./northstar";

export interface PythonFiles {
  list(): { name: string }[];
  read(name: string): string | null;
  write(name: string, content: string): { ok: true } | { ok: false; error: string };
  remove(name: string): boolean;
}

export interface PythonRun {
  engine: LabEngine;
  files: PythonFiles;
  source: string;
  /** Shown in tracebacks, e.g. C:\Lab\Get-StaleUsers.py. */
  filename: string;
  argv: string[];
  stdout(line: string): void;
  stderr(line: string): void;
  auditSource?: AuditSource;
  limits?: { timeMs?: number; maxSteps?: number };
}

export const PYTHON_VERSION = "Python 3.12.0 (Northstar lab subset)";

/** Run a script; returns its exit code. */
export function runPython(run: PythonRun): number {
  let outBuf = "";
  let errBuf = "";
  const flushLines = (buf: string, sink: (line: string) => void): string => {
    const parts = buf.split("\n");
    const rest = parts.pop() ?? "";
    for (const p of parts) sink(p.replace(/\r$/, ""));
    return rest;
  };
  const actor = run.engine.actor();
  const host: PyHost = {
    stdout: (text) => {
      outBuf = flushLines(outBuf + text, run.stdout);
    },
    stderr: (text) => {
      errBuf = flushLines(errBuf + text, run.stderr);
    },
    readFile: (name) => run.files.read(name),
    writeFile: (name, content) => {
      const r = run.files.write(name, content);
      return r.ok ? null : r.error;
    },
    removeFile: (name) => run.files.remove(name),
    listFiles: () => run.files.list().map((f) => f.name),
    now: () => run.engine.now(),
    argv: run.argv,
    env: {
      COMPUTERNAME: "NS-ADM01",
      USERNAME: actor?.sam ?? "unknown",
      USERDOMAIN: "NORTHSTAR",
      USERPROFILE: `C:\\Users\\${actor?.sam ?? "unknown"}`,
      PATH: "C:\\Windows\\system32;C:\\Windows;C:\\Program Files\\Python312",
      OS: "Windows_NT",
      PROCESSOR_ARCHITECTURE: "AMD64",
    },
    module: (name, interp) => (name === "northstar" ? northstarModule(interp, run.engine, run.auditSource ?? "Python") : null),
  };
  const interp = new Interp(host, { timeMs: run.limits?.timeMs ?? 10_000, maxSteps: run.limits?.maxSteps ?? 2_000_000 });
  let code: number;
  try {
    code = run.engine.batch(() => interp.run(run.source, run.filename));
  } finally {
    interp.closeFiles();
    if (outBuf) run.stdout(outBuf);
    if (errBuf) run.stderr(errBuf);
  }
  return code;
}
