// Learning commands: list, start, check, hint, submit and abandon the lab's
// exercises from the console. The Learn page drives the same engine methods,
// so an exercise started here shows up there and the other way round.

import { LabError } from "../../lab/lab-error";
import {
  DISCLAIMER,
  EXERCISES,
  exerciseById,
  exerciseDetails,
  exerciseHints,
  exerciseProgress,
  fillPlaceholders,
  HINT_PENALTY,
  labFilesFrom,
  prepareExerciseFiles,
  TRACKS,
} from "../../lab/learning";
import type { CriterionResult, ExerciseDef, ExerciseMode } from "../../lab/learning-types";
import { PERSONAS } from "../../lab/permissions";
import type { LearningAttempt } from "../../lab/types";
import { wildcardMatch } from "../../lab/util";
import type { CmdContext, CommandDef } from "../runtime";
import { PSObject, toStr } from "../values";
import { command, p } from "./helpers";

const LEARN = "Northstar.Learning";
const T = (name: string) => `NorthstarLab.Learning.${name}`;

function fail(ctx: CmdContext, error: unknown): never {
  if (error instanceof LabError) ctx.terminate(ctx.error(error.message, { category: error.code === "NotFound" ? "ObjectNotFound" : "InvalidOperation", errorId: `${error.code},${ctx.name}` }));
  throw error;
}

const files = (ctx: CmdContext) => labFilesFrom(ctx.rt.workspace);
const personaLabel = (id: string) => PERSONAS.find((x) => x.id === id)?.label ?? id;
const trackTitle = (id: string) => TRACKS.find((t) => t.id === id)?.title ?? id;
const modeLabel = (mode: ExerciseMode) => (mode === "guided" ? "Guided" : "Assessment");

function requireDef(ctx: CmdContext, id: string): ExerciseDef {
  const def = exerciseById(id) ?? EXERCISES.find((e) => e.title.toLowerCase() === id.toLowerCase());
  if (!def) ctx.terminate(ctx.error(`There's no exercise '${id}'. Get-LabExercise lists them.`, { category: "ObjectNotFound", errorId: `ExerciseNotFound,${ctx.name}` }));
  return def as ExerciseDef;
}

function resultRow(r: CriterionResult) {
  const status = r.pending ? "Pending" : r.passed ? "Pass" : "Fail";
  return PSObject.from({ Status: status, Kind: r.optional ? "Optional" : "Required", Criterion: r.label, Evidence: r.evidence, Id: r.id }, [T("CriterionResult")], { view: "table", display: ["Status", "Kind", "Criterion", "Evidence"], toStringValue: `${status}: ${r.label}` });
}

function attemptObject(a: LearningAttempt) {
  const def = exerciseById(a.exerciseId);
  const minutes = Math.max(0, Math.round((Date.parse(a.finishedAt) - Date.parse(a.startedAt)) / 60_000));
  return PSObject.from(
    {
      Exercise: a.exerciseId,
      Title: def?.title ?? a.exerciseId,
      Mode: modeLabel(a.mode),
      Outcome: a.outcome[0].toUpperCase() + a.outcome.slice(1),
      Score: a.score,
      HintsUsed: a.hintsUsed,
      Minutes: minutes,
      Started: new Date(a.startedAt),
      Finished: new Date(a.finishedAt),
      Passed: a.results.filter((r) => r.passed).map((r) => r.label),
      NotMet: a.results.filter((r) => !r.passed).map((r) => `${r.optional ? "(optional) " : ""}${r.label}: ${r.evidence}`),
      Actions: a.actions.length,
      Id: a.id,
    },
    [T("Attempt")],
    { view: "table", display: ["Finished", "Exercise", "Mode", "Outcome", "Score", "HintsUsed"], toStringValue: `${a.exerciseId} ${a.outcome} ${a.score}` },
  );
}

const getExercise = command({
  name: "Get-LabExercise",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Lists the lab's learning exercises, or shows one exercise's brief, objectives and status.",
  description: `Exercises are judged on what you actually change in the lab and on the actions in the audit log, not on the commands you type. ${DISCLAIMER}`,
  examples: [
    { code: "Get-LabExercise", remarks: "Every exercise, with your best score." },
    { code: "Get-LabExercise -Track az104", remarks: "One track." },
    { code: "Get-LabExercise az-rbac-scope", remarks: "One exercise in detail." },
    { code: "Get-LabExercise -Active", remarks: "The exercise in progress, with its brief." },
  ],
  params: [p.str("Id", { position: 0 }), p.str("Track", { validateSet: TRACKS.map((t) => t.id) }), p.sw("Active")],
  end(ctx, params) {
    const world = ctx.rt.engine.world;
    const active = world.learning?.active ?? null;
    if (params.Active === true) {
      if (!active) return ctx.writeWarning("No exercise is in progress. Start one with Start-LabExercise -Id <id>.");
      return ctx.emit(detail(ctx, exerciseById(active.exerciseId) as ExerciseDef));
    }
    if (params.Id !== undefined && !/[*?]/.test(toStr(params.Id))) return ctx.emit(detail(ctx, requireDef(ctx, toStr(params.Id))));
    const progress = exerciseProgress(world);
    for (const def of EXERCISES) {
      if (params.Track !== undefined && def.track !== toStr(params.Track)) continue;
      if (params.Id !== undefined && !wildcardMatch(def.id, toStr(params.Id))) continue;
      const pr = progress.get(def.id);
      ctx.emit(
        PSObject.from(
          {
            Id: def.id,
            Track: trackTitle(def.track),
            Level: def.level,
            Minutes: def.minutes,
            Title: def.title,
            Persona: personaLabel(def.persona),
            Attempts: pr?.attempts ?? 0,
            Best: pr && pr.attempts ? pr.best : null,
            Status: active?.exerciseId === def.id ? `In progress (${modeLabel(active.mode)})` : pr?.passedAssessment ? "Passed (assessment)" : pr?.passedGuided ? "Passed (guided)" : pr?.attempts ? "Attempted" : "Not started",
          },
          [T("Exercise")],
          { view: "table", display: ["Id", "Level", "Minutes", "Title", "Status", "Best"], toStringValue: def.id },
        ),
      );
    }
  },
});

function detail(ctx: CmdContext, def: ExerciseDef): PSObject {
  const world = ctx.rt.engine.world;
  const active = world.learning?.active?.exerciseId === def.id ? world.learning.active : null;
  const pr = exerciseProgress(world).get(def.id);
  const details = exerciseDetails(world, def, active);
  return PSObject.from(
    {
      Id: def.id,
      Title: def.title,
      Track: trackTitle(def.track),
      Level: def.level,
      Minutes: def.minutes,
      Persona: personaLabel(def.persona),
      Status: active ? `In progress (${modeLabel(active.mode)}, started ${active.startedAt.slice(11, 16)})` : pr?.attempts ? `${pr.attempts} attempt${pr.attempts === 1 ? "" : "s"}, best ${pr.best}` : "Not started",
      Summary: def.summary,
      Brief: def.brief,
      Details: details.map((d) => `${d.label}: ${d.value}`),
      Objectives: def.objectives,
      Prerequisites: def.prerequisites,
      InitialState: def.initialState,
      RequiredOutcome: def.requiredOutcome,
      Concepts: def.concepts.map((c) => c.title),
      Steps: def.steps.length,
      Hints: exerciseHints(def).length,
    },
    [T("ExerciseDetail")],
    { view: "list", toStringValue: def.id },
  );
}

const startExercise = command({
  name: "Start-LabExercise",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Starts an exercise: applies its starting state, switches to its persona and puts its files in C:\\Lab.",
  description: "Guided mode shows the steps and checks them as you go; Assessment mode gives only the brief, and each hint costs points. One exercise runs at a time.",
  examples: [
    { code: "Start-LabExercise -Id ps-unlock-pipeline", remarks: "Guided mode (the default)." },
    { code: "Start-LabExercise -Id az-storage-harden -Mode Assessment", remarks: "Brief only; hints cost 10 points each." },
  ],
  params: [p.str("Id", { position: 0, mandatory: true }), p.str("Mode", { validateSet: ["Guided", "Assessment"] })],
  supportsShouldProcess: true,
  end(ctx, params) {
    const def = requireDef(ctx, toStr(params.Id));
    const mode: ExerciseMode = toStr(params.Mode ?? "Guided").toLowerCase() === "assessment" ? "assessment" : "guided";
    if (!ctx.shouldProcess(def.title, `Start-LabExercise (${modeLabel(mode)}): apply the exercise's starting state`)) return;
    const running = ctx.rt.engine.world.learning?.active;
    if (running) ctx.terminate(ctx.error(`"${exerciseById(running.exerciseId)?.title ?? running.exerciseId}" is still in progress. Submit-LabExercise or Stop-LabExercise first.`, { category: "ResourceExists", errorId: `ExerciseInProgress,${ctx.name}` }));
    const written = prepareExerciseFiles(def, ctx.rt.workspace);
    let active;
    try {
      active = ctx.rt.engine.startExercise(def.id, mode, files(ctx));
    } catch (error) {
      fail(ctx, error);
    }
    ctx.rt.refreshIdentity();
    ctx.writeHost(`${def.title} (${modeLabel(mode)})`, { fg: "Cyan" });
    ctx.writeHost(`Acting as: ${personaLabel(def.persona)}`);
    if (written.length) ctx.writeHost(`Added to C:\\Lab: ${written.join(", ")}`);
    ctx.writeHost("");
    ctx.writeHost(def.brief);
    for (const d of exerciseDetails(ctx.rt.engine.world, def, active)) ctx.writeHost(`  ${d.label}: ${d.value}`, { fg: "Yellow" });
    ctx.writeHost("");
    if (mode === "guided") {
      def.steps.forEach((s, i) => {
        ctx.writeHost(`${i + 1}. ${s.title}: ${s.body}`);
        for (const c of s.commands ?? []) ctx.writeHost(`     ${fillPlaceholders(c, active?.context)}`, { fg: "DarkGray" });
        if (s.gui) ctx.writeHost(`     Or in the lab: ${s.gui}`, { fg: "DarkGray" });
      });
      ctx.writeHost("");
    }
    ctx.writeHost(`Test-LabExercise checks progress, Get-LabExerciseHint gives a hint${mode === "assessment" ? ` (-${HINT_PENALTY} points each)` : ""}, Submit-LabExercise finishes.`, { fg: "DarkGray" });
  },
});

const testExercise = command({
  name: "Test-LabExercise",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Checks the exercise in progress against the lab's current state, criterion by criterion.",
  description: "Slow checks (such as terraform plan) run only with -Full, and always when you submit.",
  examples: [
    { code: "Test-LabExercise", remarks: "Which criteria pass now." },
    { code: "Test-LabExercise -Full | Where-Object Status -ne 'Pass'", remarks: "Everything still to do, including slow checks." },
  ],
  params: [p.sw("Full")],
  end(ctx, params) {
    let ev;
    try {
      ev = ctx.rt.engine.checkExercise(files(ctx), params.Full === true);
    } catch (error) {
      fail(ctx, error);
    }
    const required = ev.results.filter((r) => !r.optional);
    const met = required.filter((r) => r.passed).length;
    ctx.writeHost(`${exerciseById(ctx.rt.engine.world.learning?.active?.exerciseId)?.title ?? "Exercise"}: ${met} of ${required.length} required criteria met${ev.results.some((r) => r.pending) ? " (slow checks pending: add -Full)" : ""}. Score now ${ev.score}.`, { fg: ev.passed ? "Green" : "Yellow" });
    for (const r of ev.results) ctx.emit(resultRow(r));
  },
});

const getHint = command({
  name: "Get-LabExerciseHint",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Shows the next hint for the exercise in progress. In Assessment mode each hint costs points.",
  examples: [{ code: "Get-LabExerciseHint", remarks: "The next hint." }],
  params: [],
  supportsShouldProcess: true,
  end(ctx) {
    const active = ctx.rt.engine.world.learning?.active;
    if (active?.mode === "assessment" && !ctx.shouldProcess("the exercise score", `Reveal a hint (-${HINT_PENALTY} points)`)) return;
    let h;
    try {
      h = ctx.rt.engine.revealExerciseHint();
    } catch (error) {
      fail(ctx, error);
    }
    if (active?.mode === "assessment") ctx.writeWarning(`Hint ${h.number} of ${h.total}: -${HINT_PENALTY} points.`);
    else ctx.writeHost(`Hint ${h.number} of ${h.total}`, { fg: "Cyan" });
    ctx.emit(fillPlaceholders(h.hint, active?.context));
  },
});

const submitExercise = command({
  name: "Submit-LabExercise",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Finishes the exercise in progress: every criterion is checked against the lab and the attempt is recorded with a review.",
  examples: [{ code: "Submit-LabExercise", remarks: "Score, what passed, what didn't and the model answer." }],
  params: [],
  supportsShouldProcess: true,
  end(ctx) {
    const active = ctx.rt.engine.world.learning?.active;
    const def = exerciseById(active?.exerciseId);
    if (!active || !def) ctx.terminate(ctx.error("No exercise is in progress.", { category: "ObjectNotFound", errorId: `NoActiveExercise,${ctx.name}` }));
    if (!ctx.shouldProcess(def?.title ?? "", "Submit-LabExercise")) return;
    let attempt;
    try {
      attempt = ctx.rt.engine.submitExercise(files(ctx));
    } catch (error) {
      fail(ctx, error);
    }
    ctx.writeHost(`${def?.title}: ${attempt.outcome === "passed" ? "PASSED" : "NOT PASSED"} with ${attempt.score} points.`, { fg: attempt.outcome === "passed" ? "Green" : "Red" });
    for (const r of attempt.results) ctx.writeHost(`  ${r.passed ? "[x]" : "[ ]"} ${r.optional ? "(optional) " : ""}${r.label}: ${r.evidence}`, { fg: r.passed ? "Green" : r.optional ? "DarkGray" : "Red" });
    ctx.writeHost("");
    ctx.writeHost("Model answer:", { fg: "Cyan" });
    for (const line of def?.solution ?? []) ctx.writeHost(`  ${fillPlaceholders(line, active?.context)}`);
    ctx.writeHost("The Learn page has the full review: your actions, the concepts and what to try next.", { fg: "DarkGray" });
    ctx.emit(attemptObject(attempt));
  },
});

const stopExercise = command({
  name: "Stop-LabExercise",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Abandons the exercise in progress. The attempt is recorded as abandoned and the lab is left as it is.",
  examples: [{ code: "Stop-LabExercise", remarks: "Give up on this one for now." }],
  params: [],
  supportsShouldProcess: true,
  end(ctx) {
    const active = ctx.rt.engine.world.learning?.active;
    if (!active) ctx.terminate(ctx.error("No exercise is in progress.", { category: "ObjectNotFound", errorId: `NoActiveExercise,${ctx.name}` }));
    if (!ctx.shouldProcess(exerciseById(active?.exerciseId)?.title ?? "", "Stop-LabExercise")) return;
    try {
      ctx.emit(attemptObject(ctx.rt.engine.abandonExercise(files(ctx))));
    } catch (error) {
      fail(ctx, error);
    }
  },
});

const getAttempt = command({
  name: "Get-LabExerciseAttempt",
  module: LEARN,
  kind: "Simulated",
  synopsis: "Lists your recorded exercise attempts, newest first.",
  examples: [
    { code: "Get-LabExerciseAttempt -First 5", remarks: "The last five." },
    { code: "Get-LabExerciseAttempt -Exercise az-* | Format-List Title, Outcome, Score, NotMet", remarks: "What was missing in the Azure attempts." },
  ],
  params: [p.str("Exercise", { position: 0 }), p.int("First")],
  end(ctx, params) {
    let list = ctx.rt.engine.world.learning?.attempts ?? [];
    if (params.Exercise !== undefined) list = list.filter((a) => wildcardMatch(a.exerciseId, toStr(params.Exercise)));
    if (typeof params.First === "number") list = list.slice(0, Math.max(0, params.First));
    for (const a of list) ctx.emit(attemptObject(a));
  },
});

export const LEARNING_COMMANDS: CommandDef[] = [getExercise, startExercise, testExercise, getHint, submitExercise, stopExercise, getAttempt];
