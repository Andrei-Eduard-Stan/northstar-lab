import { DownloadIcon, HistoryIcon, PlayIcon } from "lucide-react";
import { EmptyState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRef } from "react";
import { useStartExercise } from "@/hooks/use-start-exercise";
import { exerciseById, fillPlaceholders, HINT_PENALTY } from "@/lab/learning";
import type { LearningAttempt, World } from "@/lab/types";
import { formatDateTime } from "@/lib/lab-format";
import { downloadReview } from "@/lib/learning-export";
import { durationText, focusActiveExercise, MODE_LABEL, OUTCOME_LABEL, OUTCOME_TONE } from "@/lib/learn-ui";
import { cn } from "@/lib/utils";

/** Recorded attempts, newest first; each opens its review. */
export function AttemptHistory({ world, onOpen }: { world: World; onOpen: (id: string) => void }) {
  const attempts = world.learning?.attempts ?? [];
  if (!attempts.length) {
    return <EmptyState icon={HistoryIcon} title="No attempts yet" description="Submitted and abandoned exercises appear here with a review: what passed, what you did and a model answer." />;
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Exercise</TableHead>
            <TableHead>Mode</TableHead>
            <TableHead>Result</TableHead>
            <TableHead className="text-right">Score</TableHead>
            <TableHead className="text-right">Hints</TableHead>
            <TableHead>Finished</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {attempts.map((a) => (
            <TableRow key={a.id}>
              <TableCell className="max-w-72">
                <Button variant="link" className="h-auto p-0 text-left whitespace-normal" onClick={() => onOpen(a.id)}>
                  {exerciseById(a.exerciseId)?.title ?? a.exerciseId}
                </Button>
              </TableCell>
              <TableCell>{MODE_LABEL[a.mode]}</TableCell>
              <TableCell>
                <StatusBadge tone={OUTCOME_TONE[a.outcome]}>{OUTCOME_LABEL[a.outcome]}</StatusBadge>
              </TableCell>
              <TableCell className="text-right tabular-nums">{a.outcome === "abandoned" ? "–" : a.score}</TableCell>
              <TableCell className="text-right tabular-nums">{a.hintsUsed}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDateTime(a.finishedAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** One attempt's review: criteria with evidence, the learner's actions, the model answer and the concepts. */
export function AttemptReviewSheet({ world, attemptId, onClose }: { world: World; attemptId: string | null; onClose: () => void }) {
  const attempt: LearningAttempt | undefined = (world.learning?.attempts ?? []).find((a) => a.id === attemptId);
  const def = exerciseById(attempt?.exerciseId);
  const started = useRef(false);
  const start = useStartExercise(() => {
    started.current = true;
    onClose();
  });
  const busy = Boolean(world.learning?.active);

  return (
    <Sheet open={Boolean(attempt)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="w-full sm:max-w-2xl"
        onCloseAutoFocus={(event) => {
          if (!started.current) return;
          started.current = false;
          event.preventDefault();
          focusActiveExercise();
        }}
      >
        {attempt && (
          <>
            <SheetHeader className="pb-0">
              <SheetTitle className="break-words">Review: {def?.title ?? attempt.exerciseId}</SheetTitle>
              <SheetDescription>
                {MODE_LABEL[attempt.mode]} attempt finished {formatDateTime(attempt.finishedAt)} after {durationText(attempt.startedAt, Date.parse(attempt.finishedAt))}.
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-5 px-4 pb-6">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={OUTCOME_TONE[attempt.outcome]}>{OUTCOME_LABEL[attempt.outcome]}</StatusBadge>
                {attempt.outcome !== "abandoned" && <span className="text-2xl font-semibold tabular-nums">{attempt.score}</span>}
                {attempt.outcome !== "abandoned" && <span className="text-sm text-muted-foreground">points</span>}
                <span className="text-sm text-muted-foreground">
                  · {attempt.hintsUsed} hint{attempt.hintsUsed === 1 ? "" : "s"}
                  {attempt.mode === "assessment" && attempt.hintsUsed ? ` (-${attempt.hintsUsed * HINT_PENALTY})` : ""}
                </span>
              </div>

              <section className="space-y-2 rounded-md border p-3">
                <h3 className="text-sm font-semibold">Export your review</h3>
                <p className="text-xs text-muted-foreground">Download a Markdown note for Obsidian or a structured JSON handoff for ChatGPT. Exports are local, include simulated identities and action evidence, and do not contain the complete lab state or model answer. Review before sharing.</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => downloadReview(attempt, def, "md") }>
                    <DownloadIcon aria-hidden="true" /> Markdown (.md)
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => downloadReview(attempt, def, "json") }>
                    <DownloadIcon aria-hidden="true" /> JSON (.json)
                  </Button>
                </div>
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Criteria</h3>
                <ul className="space-y-2">
                  {attempt.results.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-start gap-2 text-sm">
                      <StatusBadge tone={r.passed ? "success" : r.optional ? "warning" : "danger"}>{r.passed ? "Met" : r.optional ? "Optional" : "Not met"}</StatusBadge>
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{r.label}</span>
                        {r.optional && <span className="text-muted-foreground"> (optional)</span>}
                        <span className="block break-words text-muted-foreground">{r.evidence}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">What you did ({attempt.actions.length} recorded action{attempt.actions.length === 1 ? "" : "s"})</h3>
                {attempt.actions.length ? (
                  <ol className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2 text-xs">
                    {attempt.actions.map((a, i) => (
                      <li key={`${a.at}-${i}`} className={cn("grid gap-x-2 sm:grid-cols-[4.5rem_8rem_1fr]", a.outcome !== "Success" && "text-red-800 dark:text-red-300")}>
                        <span className="text-muted-foreground tabular-nums">{a.at.slice(11, 19)}</span>
                        <span className="text-muted-foreground">{a.source}</span>
                        <span className="min-w-0 break-words">
                          <span className="font-medium">{a.operation}</span> {a.target}
                          {a.outcome !== "Success" && ` (${a.outcome})`}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-sm text-muted-foreground">No changes or tests were recorded while the exercise ran.</p>
                )}
              </section>

              {def && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">Model answer</h3>
                  <pre className="overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs break-words whitespace-pre-wrap">
                    <code>{def.solution.map((l) => fillPlaceholders(l, attempt.context)).join("\n")}</code>
                  </pre>
                  <p className="text-xs text-muted-foreground">One good answer. Others that reach the same state pass too: the checks read the lab, not the commands.</p>
                </section>
              )}

              {def && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">Concepts</h3>
                  <dl className="space-y-2 text-sm">
                    {def.concepts.map((c) => (
                      <div key={c.title}>
                        <dt className="font-medium">{c.title}</dt>
                        <dd className="text-muted-foreground">{c.body}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              {def && (
                <section className="space-y-2 border-t pt-3">
                  <h3 className="text-sm font-semibold">Try again</h3>
                  {busy && <p className="text-sm text-muted-foreground">Finish the exercise in progress first.</p>}
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => void start(def, "guided")}>
                      <PlayIcon aria-hidden="true" />
                      Guided
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void start(def, "assessment")}>
                      <PlayIcon aria-hidden="true" />
                      Assessment
                    </Button>
                  </div>
                </section>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
