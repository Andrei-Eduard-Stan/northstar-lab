// Shapes for the learning engine (Phase 6): exercises, their observable
// assessment criteria, and what a check can see. Kept apart from the
// catalogue so exercise files and the engine can share them without cycles.

import type { LabEngine } from "./engine";
import type { PersonaId } from "./permissions";
import type { AuditEntry, World } from "./types";

export type TrackId = "powershell" | "windows-server" | "identity" | "az104" | "sc300" | "networking" | "endpoint" | "troubleshooting" | "python" | "iac";
export type ExerciseMode = "guided" | "assessment";
export type ExerciseLevel = "Foundation" | "Intermediate" | "Advanced";

/** Read-only view of C:\Lab for checks that inspect files a learner produced. */
export interface LabFiles {
  read(name: string): string | null;
  list(): string[];
  /** ISO time the file was last written, or null. */
  modified(name: string): string | null;
}

export interface CheckContext {
  world: World;
  engine: LabEngine;
  /** What the learner did since the exercise started (Lab Control and baseline entries excluded). */
  actions: AuditEntry[];
  /** Values the setup recorded: the accounts it locked, the device it broke. */
  context: Record<string, string>;
  files: LabFiles;
  nowMs: number;
  startedAt: string;
  /** C:\Lab file timestamps when the exercise started. */
  fileSnapshot: Record<string, string>;
}

export interface CheckOutcome {
  passed: boolean;
  evidence: string;
}

export interface Criterion {
  id: string;
  label: string;
  /** Best practice: counts towards the score but doesn't decide pass or fail. */
  optional?: boolean;
  /** Slow to evaluate (a Terraform plan): checked on demand, not live. */
  slow?: boolean;
  check(ctx: CheckContext): CheckOutcome;
}

export interface GuidedStep {
  title: string;
  body: string;
  /** Commands to try in the console. */
  commands?: string[];
  /** Where to do it in the portal-style pages instead. */
  gui?: string;
  /** Criteria this step satisfies (its tick comes from the real state). */
  completes?: string[];
}

export interface ExerciseDef {
  id: string;
  track: TrackId;
  title: string;
  level: ExerciseLevel;
  minutes: number;
  /** The persona with the rights the task needs. */
  persona: PersonaId;
  summary: string;
  objectives: string[];
  prerequisites: string[];
  /** The request, as a colleague or ticket would put it. Assessment mode shows only this. */
  brief: string;
  initialState: string[];
  requiredOutcome: string[];
  concepts: { title: string; body: string }[];
  steps: GuidedStep[];
  hints: string[];
  /** A model answer, shown after the attempt is submitted. */
  solution: string[];
  /** Prepare the starting state on a draft world; record anything the checks need in ctx. */
  setup?(draft: World, nowMs: number, ctx: Record<string, string>): void;
  /** Facts for the exercise card that the setup chose (who, which device). Step commands can use {{key}} for context values. */
  details?(world: World, ctx: Record<string, string>): { label: string; value: string }[];
  criteria: Criterion[];
  /** Service desk scenario this exercise runs (troubleshooting track). */
  scenarioId?: string;
  /** Files the exercise works with, put in C:\Lab when it starts (existing files are kept). */
  files?: { name: string; content: string }[];
}

export interface CriterionResult {
  id: string;
  label: string;
  optional: boolean;
  passed: boolean;
  evidence: string;
  /** A slow check that hasn't run yet. */
  pending?: boolean;
}

export interface Evaluation {
  results: CriterionResult[];
  passed: boolean;
  score: number;
  hintsUsed: number;
  evaluatedAt: string;
}
