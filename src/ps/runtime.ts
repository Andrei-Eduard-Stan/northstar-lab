// Contracts between the interpreter and the commands it hosts. Commands
// depend only on these types, never on the interpreter module itself.

import type { LabEngine } from "../lab/engine";
import type { ErrorCategory } from "./errors";
import type { ErrorRecordValue, ScriptBlockValue } from "./values";

export type ParamType =
  | "string"
  | "string[]"
  | "int"
  | "double"
  | "bool"
  | "switch"
  | "object"
  | "object[]"
  | "scriptblock"
  | "hashtable"
  | "datetime"
  | "timespan"
  | "securestring";

export interface ParamDef {
  name: string;
  type: ParamType;
  aliases?: string[];
  position?: number;
  mandatory?: boolean;
  pipeline?: boolean;
  pipelineByName?: boolean;
  sets?: string[];
  help?: string;
  validateSet?: string[];
}

export interface CommandExample {
  code: string;
  remarks: string;
}

export type Params = Record<string, unknown>;

export interface PipelineInput {
  value: unknown;
  hasInput: boolean;
}

export interface CommandDef {
  name: string;
  module: string;
  /** "Simulated" commands act on the lab model; "Language" ones are interpreter built-ins. */
  kind: "Language" | "Simulated" | "Workspace";
  synopsis: string;
  description?: string;
  notes?: string;
  examples?: CommandExample[];
  params: ParamDef[];
  defaultSet?: string;
  supportsShouldProcess?: boolean;
  confirmImpact?: "Low" | "Medium" | "High";
  outputType?: string;
  /** A native program (python.exe): every argument, including -switch tokens, arrives as text in p.Arguments. */
  rawArgs?: boolean;
  /** Unknown -Name value pairs are collected in params.__dynamic instead of failing (template parameters on New-AzResourceGroupDeployment). */
  dynamicParams?: boolean;
  begin?(ctx: CmdContext, p: Params): void;
  process?(ctx: CmdContext, p: Params, input: PipelineInput): void;
  end?(ctx: CmdContext, p: Params): void;
}

export type HostStream = "output" | "host" | "error" | "warning" | "verbose" | "info";

export interface HostLine {
  stream: HostStream;
  text: string;
  fg?: string;
  bg?: string;
}

export interface WorkspaceFileInfo {
  name: string;
  content: string;
  modified: string;
}

export interface Workspace {
  list(): WorkspaceFileInfo[];
  read(name: string): string | null;
  write(name: string, content: string): { ok: true } | { ok: false; error: string };
  remove(name: string): boolean;
  exists(name: string): boolean;
}

export interface CommandSummary {
  name: string;
  commandType: "Cmdlet" | "Function" | "Alias" | "ExternalScript";
  source: string;
  version: string;
  definition: string;
  def?: CommandDef;
  synopsis?: string | null;
  params?: string[];
}

export interface ModuleSummary {
  name: string;
  path: string;
  exported: string[];
}

export interface HistoryEntry {
  id: number;
  commandLine: string;
  start: Date;
  end: Date;
  status: "Completed" | "Failed";
}

/** A Connect-MgGraph session: the signed-in account and the delegated scopes it consented to. */
export interface GraphSession {
  account: string;
  accountId: string;
  persona: string;
  scopes: string[];
  connectedAt: Date;
}

/** A Connect-AzAccount session and the subscription selected in its context. */
export interface AzSession {
  account: string;
  accountId: string;
  persona: string;
  subscriptionId: string | null;
  connectedAt: Date;
}

export interface CloudSessions {
  graph?: GraphSession;
  az?: AzSession;
}

export interface Runtime {
  readonly engine: LabEngine;
  readonly workspace: Workspace;
  /** The computer commands run on: NS-ADM01, or the target inside Invoke-Command. */
  readonly computer: string;
  readonly width: number;
  readonly location: string;
  readonly history: HistoryEntry[];
  getVariable(name: string): unknown;
  setVariable(name: string, value: unknown): void;
  removeVariable(name: string): boolean;
  listVariables(): { name: string; value: unknown }[];
  listCommands(): CommandSummary[];
  resolveCommand(name: string): CommandSummary | null;
  setAlias(name: string, target: string): void;
  importModule(path: string, force: boolean): ModuleSummary;
  removeModule(name: string): boolean;
  listModules(): ModuleSummary[];
  exportModuleMembers(functions: string[]): void;
  invokeExpression(code: string, emit: (value: unknown) => void): void;
  clearHost(): void;
  formatOutput(items: unknown[]): string[];
  getMember(target: unknown, name: string): unknown;
  memberList(target: unknown): { name: string; memberType: string; definition: string }[];
  executionPolicy: string;
  /** Cloud sessions (Microsoft Graph, Azure) held by the console on the computer commands run on. */
  cloudSession(): CloudSessions;
  /** Set $LASTEXITCODE (native programs). */
  setExitCode(code: number): void;
  /** Re-read the acting persona ($env:USERNAME and friends) after it changes. */
  refreshIdentity(): void;
}

export interface CmdContext {
  readonly name: string;
  readonly def: CommandDef;
  readonly rt: Runtime;
  readonly state: Record<string, unknown>;
  /** Parameters bound explicitly (named, positional, splatted or from the pipeline). */
  readonly bound: Set<string>;
  /** -WhatIf (or $WhatIfPreference) applies to this call: preview only. */
  readonly whatIf: boolean;
  emit(value: unknown): void;
  emitEnumerated(value: unknown): void;
  writeHost(text: string, options?: { fg?: string; bg?: string; noNewline?: boolean }): void;
  writeWarning(text: string): void;
  writeVerbose(text: string): void;
  writeInfo(text: string): void;
  writeError(record: ErrorRecordValue): void;
  error(message: string, options?: { category?: ErrorCategory; errorId?: string; exceptionType?: string; exceptionTypes?: string[]; target?: unknown }): ErrorRecordValue;
  terminate(record: ErrorRecordValue): never;
  shouldProcess(target: string, action: string): boolean;
  /** Stop upstream commands (Select-Object -First). */
  stopUpstream(): never;
  /** Read a variable as seen from the scope the command runs in. */
  variable(name: string): unknown;
  invoke(block: ScriptBlockValue, dollarUnder?: unknown, args?: unknown[], out?: (value: unknown) => void): unknown[];
  /** Run a script block as if on another computer: a fresh session where only $using: reaches the caller's variables. */
  invokeRemote(block: ScriptBlockValue, computer: string, args: unknown[], out: (value: unknown) => void): void;
}
