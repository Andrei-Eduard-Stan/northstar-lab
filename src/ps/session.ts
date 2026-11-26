// A console session: one interpreter bound to the lab engine and the C:\Lab
// workspace, with a transcript, history and tab completion.

import type { LabEngine } from "../lab/engine";
import { servicesOf } from "../lab/infra";
import { wildcardMatch } from "../lab/util";
import { ALL_COMMANDS } from "./all-commands";
import { CORE_ALIASES } from "./commands/core";
import { createDeviceRunner } from "./device-runner";
import { createTaskRunner } from "./task-runner";
import { formatOutput } from "./format";
import { Interpreter } from "./interpreter";
import { ParseError, parseScript } from "./parser";
import type { HostLine, Workspace } from "./runtime";
import { isEnumerable, enumerate, toStr } from "./values";

export interface TranscriptLine {
  id: number;
  kind: "command" | "output" | "host" | "error" | "warning" | "verbose" | "info" | "system";
  text: string;
  fg?: string;
  bg?: string;
  prompt?: string;
}

export interface RunSummary {
  ok: boolean;
  outputCount: number;
  errorCount: number;
}

const MAX_LINES = 5000;
const MAX_LINES_PER_RUN = 4000;
const SENSITIVE = /password|asplaintext|securestring|token|apikey|secret|credential/i;

export { ALL_COMMANDS } from "./all-commands";

export class PsSession {
  readonly engine: LabEngine;
  readonly workspace: Workspace;
  readonly interp: Interpreter;
  lines: TranscriptLine[] = [];
  history: string[] = [];
  private nextId = 1;
  private pending: unknown[] = [];
  private runLines = 0;
  private truncated = 0;
  private outputCount = 0;
  private errorCount = 0;
  private listeners = new Set<() => void>();
  private historySink?: (lines: string[]) => void;
  version = 0;
  width = 120;

  constructor(options: { engine: LabEngine; workspace: Workspace; history?: string[]; onHistory?: (lines: string[]) => void; limits?: { timeMs?: number; maxSteps?: number } }) {
    this.engine = options.engine;
    this.workspace = options.workspace;
    this.history = options.history ?? [];
    this.historySink = options.onHistory;
    this.interp = new Interpreter({
      engine: options.engine,
      workspace: options.workspace,
      commands: ALL_COMMANDS,
      aliases: CORE_ALIASES,
      limits: options.limits,
      host: {
        line: (line) => this.hostLine(line),
        output: (value) => {
          this.pending.push(value);
          this.outputCount += 1;
          if (this.pending.length >= 400) this.flush();
        },
        clear: () => {
          this.pending = [];
          this.lines = [];
        },
      },
    });
    this.interp.refreshIdentity();
    // Intune scripts run on devices through this interpreter's commands, as SYSTEM.
    this.engine.setScriptRunner(createDeviceRunner(this.engine));
    // Scheduled tasks run C:\Lab scripts with the same commands, as the task's account.
    this.engine.setTaskRunner(createTaskRunner(this.engine, this.workspace));
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.version;

  private notify() {
    this.version += 1;
    for (const l of [...this.listeners]) l();
  }

  prompt(): string {
    return `[${this.engine.actor()?.sam ?? "?"}] PS C:\\Lab> `;
  }

  private push(line: Omit<TranscriptLine, "id">) {
    if (this.runLines >= MAX_LINES_PER_RUN) {
      this.truncated += 1;
      return;
    }
    this.runLines += 1;
    this.lines.push({ ...line, id: this.nextId++ });
  }

  private flush() {
    if (this.pending.length === 0) return;
    const items = this.pending;
    this.pending = [];
    for (const text of formatOutput(items, this.width)) this.push({ kind: "output", text });
  }

  private hostLine(line: HostLine) {
    this.flush();
    const kind = line.stream === "host" ? "host" : line.stream === "output" ? "output" : line.stream;
    if (line.stream === "error") this.errorCount += 1;
    for (const text of line.text.split("\n")) this.push({ kind, text, fg: line.fg, bg: line.bg });
  }

  setWidth(columns: number) {
    this.width = Math.max(40, Math.min(240, Math.floor(columns)));
    this.interp.width = this.width;
  }

  /** Is the text a complete statement, or does it need more lines (>> prompt)? */
  needsMoreInput(text: string): boolean {
    try {
      parseScript(text, null);
      return false;
    } catch (error) {
      return error instanceof ParseError && error.incomplete;
    }
  }

  run(text: string, options: { echo?: boolean; record?: boolean; label?: string } = {}): RunSummary {
    const source = text.replace(/\s+$/, "");
    const start = new Date(this.engine.now());
    this.runLines = 0;
    this.truncated = 0;
    this.outputCount = 0;
    this.errorCount = 0;
    if (options.echo !== false) {
      const [first, ...rest] = (options.label ?? source).split("\n");
      this.push({ kind: "command", text: first, prompt: this.prompt() });
      for (const r of rest) this.push({ kind: "command", text: r, prompt: ">> " });
    }
    let ok = true;
    if (source.trim()) {
      this.engine.runDueJobs();
      ok = this.engine.batch(() => this.interp.run(source));
      this.flush();
    }
    if (this.truncated > 0) {
      this.lines.push({ id: this.nextId++, kind: "system", text: `… ${this.truncated.toLocaleString("en-GB")} more lines not shown. Narrow the output with Select-Object -First, or save it with Out-File / Export-Csv.` });
    }
    if (this.lines.length > MAX_LINES) this.lines = this.lines.slice(-MAX_LINES);
    if (options.record !== false && source.trim()) {
      const end = new Date(this.engine.now());
      this.interp.history.push({ id: this.interp.history.length + 1, commandLine: source, start, end, status: ok ? "Completed" : "Failed" });
      if (this.history.at(-1) !== source) this.history.push(source);
      if (this.history.length > 200) this.history = this.history.slice(-200);
      this.historySink?.(this.history.filter((h) => !SENSITIVE.test(h)));
    }
    this.notify();
    return { ok, outputCount: this.outputCount, errorCount: this.errorCount };
  }

  runFile(name: string): RunSummary {
    if (name.toLowerCase().endsWith(".psm1")) return this.run(`Import-Module '.\\${name}' -Force -Verbose`, { label: `Import-Module .\\${name} -Force` });
    if (name.toLowerCase().endsWith(".py")) return this.run(`python '.\\${name}'`, { label: `python .\\${name}` });
    if (name.toLowerCase().endsWith(".tf")) return this.run("terraform plan", { label: "terraform plan" });
    return this.run(`& '.\\${name}'`, { label: `.\\${name}` });
  }

  clear() {
    this.lines = [];
    this.notify();
  }

  note(text: string) {
    this.lines.push({ id: this.nextId++, kind: "system", text });
    this.notify();
  }

  /** Tab completion candidates for the token ending at `cursor`. */
  complete(line: string, cursor: number): { start: number; end: number; matches: string[] } {
    const before = line.slice(0, cursor);
    let start = before.length;
    while (start > 0 && !/[\s|;({,]/.test(before[start - 1])) start -= 1;
    const partial = before.slice(start);
    const segmentStart = Math.max(before.lastIndexOf("|"), before.lastIndexOf(";"), before.lastIndexOf("("), before.lastIndexOf("{")) + 1;
    const segment = before.slice(segmentStart, start);
    const words = segment.trim().split(/\s+/).filter(Boolean);
    const commandName = words[0];
    const result = (matches: string[]) => ({ start, end: cursor, matches: [...new Set(matches)].slice(0, 200) });
    if (partial.startsWith("$")) {
      const prefix = partial.slice(1);
      const names = [...this.interp.listVariables().map((v) => v.name), "_", "PSItem", "env:USERNAME", "env:COMPUTERNAME", "env:USERDOMAIN"];
      return result(names.filter((n) => n.toLowerCase().startsWith(prefix.toLowerCase())).sort().map((n) => `$${n}`));
    }
    if (words.length === 0) {
      const names = this.interp.listCommands().map((c) => c.name);
      const files = this.workspace.list().filter((f) => /\.ps1$/i.test(f.name)).map((f) => `.\\${f.name}`);
      return result([...names, ...files].filter((n) => n.toLowerCase().startsWith(partial.toLowerCase())).sort((a, b) => a.length - b.length || a.localeCompare(b)));
    }
    const resolved = commandName ? this.interp.resolveName(commandName, this.interp.global) : null;
    if (partial.startsWith("-")) {
      const prefix = partial.slice(1).toLowerCase();
      let params: string[] = [];
      if (resolved?.kind === "cmdlet") {
        params = [...resolved.def.params.map((x) => x.name), ...(resolved.def.supportsShouldProcess ? ["WhatIf", "Confirm"] : []), "ErrorAction", "Verbose", "ErrorVariable", "OutVariable"];
      } else if (resolved?.kind === "function") {
        params = resolved.fn.block.ast.paramBlock?.params.map((x) => x.name) ?? [];
      }
      return result(params.filter((n) => n.toLowerCase().startsWith(prefix)).map((n) => `-${n}`));
    }
    if (/^(\.\\|c:\\lab\\)/i.test(partial)) {
      const prefix = partial.replace(/^(\.\\|c:\\lab\\)/i, "");
      const lead = partial.slice(0, partial.length - prefix.length);
      return result(this.workspace.list().filter((f) => f.name.toLowerCase().startsWith(prefix.toLowerCase())).map((f) => `${lead}${f.name}`));
    }
    const previous = words.at(-1)?.toLowerCase() ?? "";
    const world = this.engine.world;
    const bare = partial.replace(/^['"]/, "").toLowerCase();
    if (/^-(computername|cimsession|targetname|cn|server)$/.test(previous) || (words.length === 1 && /^(invoke-command|test-netconnection|test-connection|resolve-dnsname|test-labdevice)$/i.test(commandName ?? ""))) {
      return result(Object.values(world.computers).map((c) => c.cn).filter((n) => n.toLowerCase().startsWith(bare)).sort());
    }
    if (/^(get|start|stop|restart|set)-service$/i.test(commandName ?? "") && (previous === "-name" || words.length === 1)) {
      const host = Object.values(world.computers).find((c) => c.cn.toLowerCase() === this.interp.computer.toLowerCase());
      return result(host ? servicesOf(world, host.id).map((s) => s.name).filter((n) => n.toLowerCase().startsWith(bare)) : []);
    }
    if (/^-(identity|members?|memberof|manager|managedby)$/.test(previous) || (resolved?.kind === "cmdlet" && resolved.def.module === "Northstar.ActiveDirectory" && words.length === 1)) {
      const wantGroups = /^-(memberof)$/.test(previous) || /group/i.test(commandName ?? "") && previous !== "-members";
      const pool = wantGroups
        ? Object.values(world.groups).map((g) => g.sam)
        : [...Object.values(world.users).map((u) => u.sam), ...(previous === "-members" ? Object.values(world.groups).map((g) => g.sam) : [])];
      const prefix = partial.replace(/^['"]/, "").toLowerCase();
      return result(pool.filter((s) => s.toLowerCase().startsWith(prefix)).sort().map((s) => (/\s/.test(s) ? `'${s}'` : s)));
    }
    if (previous === "-path" && /labshareaccess|acl/i.test(commandName ?? "")) {
      return result(Object.values(world.shares).map((s) => `\\\\NS-FS01\\${s.name}`).filter((s) => s.toLowerCase().startsWith(partial.toLowerCase())));
    }
    if (previous.startsWith("-") && resolved?.kind === "cmdlet") {
      const param = resolved.def.params.find((x) => x.name.toLowerCase() === previous.slice(1));
      if (param?.validateSet) return result(param.validateSet.filter((v) => v.toLowerCase().startsWith(partial.toLowerCase())));
    }
    const files = this.workspace.list().map((f) => `.\\${f.name}`);
    return result(files.filter((f) => wildcardMatch(f, `${partial}*`) || f.toLowerCase().startsWith(`.\\${partial.toLowerCase()}`)));
  }

  /** Values for inspection panels (first N output objects of an expression). */
  evaluate(text: string): unknown[] {
    const results: unknown[] = [];
    const saved = this.interp.host;
    this.interp.host = { line: () => undefined, output: (v) => results.push(v), clear: () => undefined };
    try {
      this.engine.batch(() => this.interp.run(text));
    } finally {
      this.interp.host = saved;
    }
    return results.flatMap((r) => (isEnumerable(r) ? enumerate(r) : [r]));
  }
}

export function describeValue(value: unknown): string {
  return toStr(value);
}
