// The learning engine (spec §11): Free Lab, Guided and Assessment modes over
// exercises in ten tracks. Completion is judged only from the resulting world
// state, the files in C:\Lab and the audited actions since the exercise began:
// never from a button press or a phrase typed into a box.

import type { LabEngine } from "./engine";
import { CLOUD_EXERCISES } from "./exercises/cloud";
import { IDENTITY_EXERCISES } from "./exercises/identity";
import { INFRA_EXERCISES } from "./exercises/infrastructure";
import type { CheckContext, CriterionResult, Evaluation, ExerciseDef, ExerciseMode, LabFiles, TrackId } from "./learning-types";
import { scenarioById } from "./scenarios";
import type { AuditEntry, LearningActive, LearningAttempt, World } from "./types";
import { iso } from "./util";

export type { CriterionResult, Evaluation, ExerciseDef, ExerciseMode, LabFiles, TrackId } from "./learning-types";

export const TRACKS: { id: TrackId; title: string; summary: string }[] = [
  { id: "powershell", title: "PowerShell", summary: "The pipeline, objects, reporting and writing reusable tools." },
  { id: "windows-server", title: "Windows Server", summary: "Services, firewall rules and remote administration." },
  { id: "identity", title: "Active Directory and hybrid identity", summary: "Accounts, OUs, groups, least privilege and Entra Connect." },
  { id: "az104", title: "Azure administration (AZ-104-inspired)", summary: "RBAC, storage, virtual machines and network security." },
  { id: "sc300", title: "Identity and access (SC-300-inspired)", summary: "Conditional Access and application credentials." },
  { id: "networking", title: "Networking fundamentals", summary: "DNS records, subnetting and address planning." },
  { id: "endpoint", title: "Endpoint administration", summary: "Intune app deployment and device check-ins." },
  { id: "troubleshooting", title: "Troubleshooting", summary: "Service desk tickets worked end to end as assessments." },
  { id: "python", title: "Python automation", summary: "Microsoft Graph from Python, paging and CSV output." },
  { id: "iac", title: "Infrastructure as code", summary: "Bicep deployments and the Terraform workflow, state and import." },
];

export const EXERCISES: ExerciseDef[] = [...IDENTITY_EXERCISES, ...INFRA_EXERCISES, ...CLOUD_EXERCISES].sort((a, b) => TRACKS.findIndex((t) => t.id === a.track) - TRACKS.findIndex((t) => t.id === b.track));

export const DISCLAIMER =
  "The AZ-104 and SC-300 tracks are inspired by skills those Microsoft certifications measure. They aren't official exam content, don't reproduce the exams, and completing them doesn't mean you'd pass one.";

/** Score points lost per hint in Assessment mode. */
export const HINT_PENALTY = 10;

export function exerciseById(id: string | null | undefined): ExerciseDef | undefined {
  return EXERCISES.find((e) => e.id === id);
}

/** Hints for an exercise: its own, or the wrapped scenario's. */
/** C:\Lab as the checks see it. */
export function labFilesFrom(ws: { list(): { name: string; modified: string }[]; read(name: string): string | null }): LabFiles {
  return {
    read: (name) => ws.read(name),
    list: () => ws.list().map((f) => f.name),
    modified: (name) => ws.list().find((f) => f.name.toLowerCase() === name.toLowerCase())?.modified ?? null,
  };
}

/** Put the exercise's files in C:\Lab (existing files are kept). Returns the names written. */
export function prepareExerciseFiles(def: ExerciseDef, ws: { exists(name: string): boolean; write(name: string, content: string): { ok: boolean } }): string[] {
  const written: string[] = [];
  for (const f of def.files ?? []) {
    if (ws.exists(f.name)) continue;
    if (ws.write(f.name, f.content).ok) written.push(f.name);
  }
  return written;
}

/** Replace {{key}} in a step command or solution line with the value the setup recorded. */
export function fillPlaceholders(text: string, context: Record<string, string> | null | undefined): string {
  return text.replace(/\{\{(\w+)\}\}/g, (all, key: string) => context?.[key] ?? `<${key}>`);
}

/** The exercise card's lab-specific facts (empty when no exercise of this id is running). */
export function exerciseDetails(world: World, def: ExerciseDef, active: LearningActive | null | undefined): { label: string; value: string }[] {
  if (!def.details || !active || active.exerciseId !== def.id) return [];
  try {
    return def.details(world, active.context);
  } catch {
    return [];
  }
}

export function exerciseHints(def: ExerciseDef): string[] {
  return def.hints.length ? def.hints : (scenarioById(def.scenarioId)?.hints ?? []);
}

/** The learner's audited actions since the exercise began (lab control and baseline excluded). */
export function learnerActions(world: World, active: LearningActive): AuditEntry[] {
  return world.audit.filter((e) => e.seq > active.startSeq && e.source !== "Lab Control" && e.source !== "Baseline");
}

/**
 * Evaluate an exercise against the current lab. Slow criteria (a Terraform
 * plan) run only when asked for, so the live checklist stays quick.
 */
export function evaluateExercise(engine: LabEngine, active: LearningActive, files: LabFiles, options: { includeSlow: boolean }): Evaluation {
  const def = exerciseById(active.exerciseId);
  const world = engine.world;
  const nowMs = engine.now();
  const results: CriterionResult[] = [];
  if (!def) return { results, passed: false, score: 0, hintsUsed: active.hintsUsed, evaluatedAt: iso(nowMs) };
  const ctx: CheckContext = { world, engine, actions: learnerActions(world, active), context: active.context, files, nowMs, startedAt: active.startedAt, fileSnapshot: active.files ?? {} };
  if (def.scenarioId) {
    const scenario = scenarioById(def.scenarioId);
    const ticket = scenario ? world.tickets[scenario.ticketId] : undefined;
    if (scenario && ticket) for (const c of scenario.verify(world, ticket, nowMs)) results.push({ ...c, optional: false });
    else results.push({ id: "ticket", label: "The ticket is open", optional: false, passed: false, evidence: "The ticket for this exercise no longer exists: abandon the exercise and start it again." });
  }
  for (const c of def.criteria) {
    if (c.slow && !options.includeSlow) {
      results.push({ id: c.id, label: c.label, optional: Boolean(c.optional), passed: false, evidence: "Checked when you select Check now or Submit.", pending: true });
      continue;
    }
    try {
      const o = c.check(ctx);
      results.push({ id: c.id, label: c.label, optional: Boolean(c.optional), passed: o.passed, evidence: o.evidence });
    } catch (error) {
      results.push({ id: c.id, label: c.label, optional: Boolean(c.optional), passed: false, evidence: `The check couldn't run: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
  return { results, ...scoreOf(results, active.mode, active.hintsUsed), hintsUsed: active.hintsUsed, evaluatedAt: iso(nowMs) };
}

/** Pass needs every required criterion; the score weighs required criteria double and loses points per hint in assessments. */
export function scoreOf(results: CriterionResult[], mode: ExerciseMode, hintsUsed: number): { passed: boolean; score: number } {
  const required = results.filter((r) => !r.optional);
  const passed = required.length > 0 && required.every((r) => r.passed);
  const weight = (r: CriterionResult) => (r.optional ? 1 : 2);
  const total = results.reduce((n, r) => n + weight(r), 0);
  const got = results.filter((r) => r.passed).reduce((n, r) => n + weight(r), 0);
  const raw = total ? Math.round((100 * got) / total) : 0;
  return { passed, score: Math.max(0, mode === "assessment" ? raw - HINT_PENALTY * hintsUsed : raw) };
}

export function buildAttempt(active: LearningActive, evaluation: Evaluation, actions: AuditEntry[], outcome: LearningAttempt["outcome"], finishedAt: string): LearningAttempt {
  return {
    id: `${active.exerciseId}-${Date.parse(finishedAt)}-${active.startSeq}`,
    exerciseId: active.exerciseId,
    mode: active.mode,
    startedAt: active.startedAt,
    finishedAt,
    outcome,
    score: outcome === "abandoned" ? 0 : evaluation.score,
    hintsUsed: active.hintsUsed,
    results: evaluation.results.map(({ id, label, optional, passed, evidence }) => ({ id, label, optional, passed, evidence })),
    actions: actions.slice(-100).map((a) => ({ at: a.at, source: a.source, operation: a.operation, target: a.target, outcome: a.outcome, message: a.message })),
    context: { ...active.context },
  };
}

/** Per exercise: attempts so far, best score and whether it has been passed (in each mode). */
export function exerciseProgress(world: World): Map<string, { attempts: number; best: number; passedGuided: boolean; passedAssessment: boolean }> {
  const out = new Map<string, { attempts: number; best: number; passedGuided: boolean; passedAssessment: boolean }>();
  for (const a of world.learning?.attempts ?? []) {
    const p = out.get(a.exerciseId) ?? { attempts: 0, best: 0, passedGuided: false, passedAssessment: false };
    p.attempts += 1;
    p.best = Math.max(p.best, a.score);
    if (a.outcome === "passed") {
      if (a.mode === "guided") p.passedGuided = true;
      else p.passedAssessment = true;
    }
    out.set(a.exerciseId, p);
  }
  return out;
}
