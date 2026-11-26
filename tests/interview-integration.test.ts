import { describe, expect, test } from "bun:test";
import { INTERVIEW_EXERCISE_IDS, INTERVIEW_PHASES } from "../src/lab/interview-prep";
import { EXERCISES } from "../src/lab/learning";
import { buildReview, reviewFilename, reviewJSON, reviewMarkdown, REVIEW_SCHEMA } from "../src/lib/learning-export";
import type { ExerciseDef } from "../src/lab/learning-types";
import type { LearningAttempt } from "../src/lab/types";

const attempt: LearningAttempt = {
  id: "ts-share-access-1795600000000-0",
  exerciseId: "ts-share-access",
  mode: "assessment",
  startedAt: "2026-11-25T09:00:00Z",
  finishedAt: "2026-11-25T09:20:00Z",
  outcome: "failed",
  score: 65,
  hintsUsed: 1,
  results: [
    { id: "share", label: "Share restored", optional: false, passed: false, evidence: "Access denied" },
    { id: "notes", label: "Ticket documented", optional: true, passed: true, evidence: "One work note" },
  ],
  actions: [{ at: "2026-11-25T09:09:00Z", source: "PowerShell", operation: "Test-LabShareAccess", target: "demo-user secret=placeholder", outcome: "Failed", message: "DO_NOT_EXPORT_RAW_AUDIT_MESSAGE" }],
  context: { secret: "DO_NOT_EXPORT_WORLD_CONTEXT" },
};
const def = { id: "ts-share-access", track: "troubleshooting", level: "Intermediate", title: "Finance share access", brief: "Investigate the access failure.", objectives: ["Diagnose access", "Verify the fix"] } as ExerciseDef;

describe("interview practice pathway", () => {
  test("references existing unique exercises without duplicating scoring definitions", () => {
    const ids = new Set(EXERCISES.map((e) => e.id));
    expect(INTERVIEW_PHASES).toHaveLength(3);
    expect(INTERVIEW_EXERCISE_IDS).toHaveLength(10);
    expect(new Set(INTERVIEW_EXERCISE_IDS).size).toBe(INTERVIEW_EXERCISE_IDS.length);
    for (const id of INTERVIEW_EXERCISE_IDS) expect(ids.has(id)).toBe(true);
  });
});

describe("exercise review export", () => {
  test("includes rubric and actions but not raw audit messages or World context", () => {
    const review = buildReview(attempt, def, "2026-11-25T09:30:00Z");
    expect(review.schema).toBe(REVIEW_SCHEMA);
    expect(review.attempt.criteria).toHaveLength(2);
    expect(review.attempt.criteria[0].passed).toBe(false);
    expect(review.attempt.score).toBe(65);
    expect(review.attempt.actions[0].target).toBe("demo-user secret=[REDACTED]");
    const raw = reviewJSON(attempt, def);
    expect(raw).not.toContain("DO_NOT_EXPORT_RAW_AUDIT_MESSAGE");
    expect(raw).not.toContain("DO_NOT_EXPORT_WORLD_CONTEXT");
    expect(JSON.parse(raw).origin).toContain("simulated enterprise");
  });

  test("makes an Obsidian-friendly Markdown note for passed and failed attempts", () => {
    const markdown = reviewMarkdown(attempt, def);
    expect(markdown).toContain("# Finance share access | Northstar Review");
    expect(markdown).toContain("## Assessment evidence");
    expect(markdown).toContain("| Not met | Share restored | Access denied |");
    expect(markdown).toContain("## Recorded actions (chronological)");
    expect(markdown).toContain("## Interview explanation (60 seconds)");
    expect(markdown).not.toContain("DO_NOT_EXPORT_RAW_AUDIT_MESSAGE");
    expect(reviewFilename(attempt, "md")).toMatch(/^northstar-ts-share-access-2026-11-25-.+\.md$/);
  });
});
