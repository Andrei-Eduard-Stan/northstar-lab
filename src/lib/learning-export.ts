/**
 * Offline, read-only bridge between Northstar's completed exercises and an
 * external study notebook or interview coach. It deliberately exports a small
 * audit projection, NOT the entire simulated World, passwords, token caches,
 * script contents or model solution.
 */
import type { ExerciseDef } from "@/lab/learning-types";
import type { LearningAttempt } from "@/lab/types";

export const REVIEW_SCHEMA = "northstar.learning.review/v1" as const;

function cleanText(text: string): string {
  // Common accidental secret shapes; this is a precaution, not a DLP system.
  return text
    .replace(/\b(password|passwd|pwd|token|secret|api[_-]?key)\s*[:=]\s*(?:\"[^\"]*\"|'[^']*'|\S+)/gi, "$1=[REDACTED]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,})\b/g, "[REDACTED]");
}

function markdownText(text: string): string {
  return cleanText(text).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

export function buildReview(attempt: LearningAttempt, def?: ExerciseDef, exportedAt = new Date().toISOString()) {
  return {
    schema: REVIEW_SCHEMA,
    origin: "Northstar Labs (simulated enterprise, not production infrastructure)",
    exportedAt,
    exercise: {
      id: attempt.exerciseId,
      title: def?.title ?? attempt.exerciseId,
      track: def?.track ?? null,
      level: def?.level ?? null,
      brief: cleanText(def?.brief ?? ""),
      objectives: (def?.objectives ?? []).map(cleanText),
    },
    attempt: {
      id: attempt.id,
      mode: attempt.mode,
      outcome: attempt.outcome,
      startedAt: attempt.startedAt,
      finishedAt: attempt.finishedAt,
      score: attempt.score,
      hintsUsed: attempt.hintsUsed,
      criteria: attempt.results.map((r) => ({
        id: r.id, label: cleanText(r.label), optional: r.optional,
        passed: r.passed, evidence: cleanText(r.evidence),
      })),
      actions: attempt.actions.map((a) => ({
        at: a.at, source: a.source, operation: cleanText(a.operation),
        target: cleanText(a.target), outcome: a.outcome,
      })),
    },
    reviewQuestions: [
      "Which observations support the root-cause hypothesis, and what remains unproven?",
      "Which actions were diagnostic, and which changed the lab state?",
      "Did I fix the cause safely, and how did I verify the outcome?",
      "What should I explain more clearly in a technical interview?",
    ],
    limitations: "Simulated assessment only. No real PowerShell, Windows Server or AD execution is implied. Review exported details before sharing outside your device.",
  };
}

export function reviewJSON(attempt: LearningAttempt, def?: ExerciseDef, exportedAt?: string): string {
  return `${JSON.stringify(buildReview(attempt, def, exportedAt), null, 2)}\n`;
}

export function reviewMarkdown(attempt: LearningAttempt, def?: ExerciseDef, exportedAt?: string): string {
  const review = buildReview(attempt, def, exportedAt);
  const { exercise, attempt: a } = review;
  const criteria = a.criteria.length
    ? a.criteria.map((c) => `| ${c.passed ? "Met" : "Not met"} | ${markdownText(c.label)}${c.optional ? " (optional)" : ""} | ${markdownText(c.evidence)} |`).join("\n")
    : "| No criteria recorded | | |";
  const actions = a.actions.length
    ? a.actions.map((action) => `| ${markdownText(action.at)} | ${markdownText(action.source)} | ${markdownText(action.operation)} | ${markdownText(action.target)} | ${markdownText(action.outcome)} |`).join("\n")
    : "| No recorded actions | | | | |";
  return [
    `# ${markdownText(exercise.title)} | Northstar Review`,
    "",
    `> **Simulated lab.** ${review.limitations}`,
    "",
    `- **Exercise ID:** \`${exercise.id}\``,
    `- **Attempt:** \`${a.id}\``,
    `- **Track:** ${exercise.track ?? "Unknown"} | **Level:** ${exercise.level ?? "Unknown"}`,
    `- **Mode:** ${a.mode} | **Outcome:** ${a.outcome} | **Score:** ${a.score}/100`,
    `- **Hints:** ${a.hintsUsed} | **Started:** ${a.startedAt} | **Finished:** ${a.finishedAt}`,
    `- **Exported:** ${review.exportedAt}`,
    "",
    "## Scenario",
    "",
    cleanText(exercise.brief) || "No scenario summary available.",
    "",
    "## Learning objectives",
    "",
    ...(exercise.objectives.length ? exercise.objectives.map((objective) => `- ${objective}`) : ["- Not recorded"]),
    "",
    "## Assessment evidence",
    "",
    "| Result | Criterion | Evidence |",
    "| --- | --- | --- |",
    criteria,
    "",
    "## Recorded actions (chronological)",
    "",
    "| Time | Source | Operation | Target | Outcome |",
    "| --- | --- | --- | --- | --- |",
    actions,
    "",
    "## Reflection (complete before checking a solution)",
    "",
    ...review.reviewQuestions.map((q) => `- **${q}**\n  - `),
    "",
    "## Interview explanation (60 seconds)",
    "",
    "**Symptom → evidence → hypothesis → safe corrective action → verification:**",
    "",
    "",
    "## Follow-up revision",
    "",
    "- [ ] Revisit any failed required criteria",
    "- [ ] Explain why each command or action was appropriate",
    "- [ ] Repeat the scenario without hints",
    "",
  ].join("\n");
}

export function reviewFilename(attempt: LearningAttempt, extension: "md" | "json"): string {
  const safeId = attempt.exerciseId.replace(/[^a-z0-9_-]/gi, "-").slice(0, 70);
  const date = attempt.finishedAt.slice(0, 10).replace(/[^0-9-]/g, "");
  return `northstar-${safeId}-${date || "review"}-${attempt.id.replace(/[^a-z0-9_-]/gi,"-").slice(-24)}.${extension}`;
}

/** Called only from an explicit user click; no network calls or background sync. */
export function downloadReview(attempt: LearningAttempt, def: ExerciseDef | undefined, format: "md" | "json"): void {
  const content = format === "md" ? reviewMarkdown(attempt, def) : reviewJSON(attempt, def);
  const blob = new Blob([content], { type: format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = reviewFilename(attempt, format);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
