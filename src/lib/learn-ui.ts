// Shared labels, tones and small helpers for the Learn page.

import type { CriterionResult, ExerciseLevel, ExerciseMode, GuidedStep } from "@/lab/learning-types";
import type { LearningAttempt } from "@/lab/types";
import type { Tone } from "@/lib/tone";

export const LEVEL_TONE: Record<ExerciseLevel, Tone> = { Foundation: "neutral", Intermediate: "info", Advanced: "warning" };
export const OUTCOME_TONE: Record<LearningAttempt["outcome"], Tone> = { passed: "success", failed: "danger", abandoned: "neutral" };
export const OUTCOME_LABEL: Record<LearningAttempt["outcome"], string> = { passed: "Passed", failed: "Not passed", abandoned: "Abandoned" };
export const MODE_LABEL: Record<ExerciseMode, string> = { guided: "Guided", assessment: "Assessment" };

export const MODES: { id: "free" | ExerciseMode; title: string; body: string }[] = [
  { id: "free", title: "Free lab", body: "No exercise running: use every page and the console as you like. Nothing is scored." },
  { id: "guided", title: "Guided", body: "Steps with commands and portal paths, ticked off live as the lab changes. Hints are free." },
  { id: "assessment", title: "Assessment", body: "The brief and the required outcome only. Check your progress when you choose; each hint costs points." },
];

export const ACTIVE_EXERCISE_ID = "active-exercise";

/** After a start, bring the exercise panel into view and move focus to it (the sheet's focus return would scroll back to the card). */
export function focusActiveExercise() {
  requestAnimationFrame(() => {
    const el = document.getElementById(ACTIVE_EXERCISE_ID);
    if (!el) return;
    el.scrollIntoView({ block: "start" });
    el.focus({ preventScroll: true });
  });
}

export type ExerciseStatus = { label: string; tone: Tone };

export function exerciseStatus(progress: { attempts: number; best: number; passedGuided: boolean; passedAssessment: boolean } | undefined, activeMode: ExerciseMode | null): ExerciseStatus {
  if (activeMode) return { label: `In progress (${MODE_LABEL[activeMode]})`, tone: "info" };
  if (progress?.passedAssessment) return { label: "Passed (assessment)", tone: "success" };
  if (progress?.passedGuided) return { label: "Passed (guided)", tone: "success" };
  if (progress?.attempts) return { label: `Attempted, best ${progress.best}`, tone: "warning" };
  return { label: "Not started", tone: "neutral" };
}

/** A guided step is done when every criterion it completes passes. Steps with nothing to check never tick. */
export function stepDone(step: GuidedStep, results: CriterionResult[]): boolean {
  const ids = step.completes ?? [];
  if (!ids.length) return false;
  return ids.every((id) => results.find((r) => r.id === id)?.passed === true);
}

export function criterionTone(r: Pick<CriterionResult, "passed" | "optional" | "pending">): Tone {
  if (r.pending) return "neutral";
  if (r.passed) return "success";
  return r.optional ? "warning" : "danger";
}

export function criterionLabel(r: Pick<CriterionResult, "passed" | "optional" | "pending">): string {
  if (r.pending) return "Not checked";
  if (r.passed) return "Met";
  return r.optional ? "Optional" : "Not met";
}

export function durationText(fromIso: string, toMs: number): string {
  const minutes = Math.max(0, Math.round((toMs - Date.parse(fromIso)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  return `${h} h ${minutes % 60} min`;
}
