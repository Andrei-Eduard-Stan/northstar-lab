import { useId, useMemo, useState } from "react";
import { CheckCircle2Icon, CircleIcon, LightbulbIcon, ListChecksIcon, SendIcon, SquareIcon } from "lucide-react";
import { CommandLine } from "@/components/learn/command-line";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/hooks/use-confirm";
import { exerciseById, exerciseDetails, exerciseHints, fillPlaceholders, HINT_PENALTY, labFilesFrom } from "@/lab/learning";
import type { CriterionResult, Evaluation } from "@/lab/learning-types";
import { personaById } from "@/lab/permissions";
import type { LearningActive, World } from "@/lab/types";
import { errorText, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { ACTIVE_EXERCISE_ID, criterionLabel, criterionTone, durationText, MODE_LABEL, stepDone } from "@/lib/learn-ui";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { engine, setPersona, useWorkspaceVersion, workspace } from "@/state/lab";
import { toast } from "sonner";

/** The exercise in progress: brief, guided steps or required outcome, criteria, hints and the finish buttons. */
export function ActiveExercise({ world, active, onFinished }: { world: World; active: LearningActive; onFinished: (attemptId: string) => void }) {
  const def = exerciseById(active.exerciseId);
  const wsVersion = useWorkspaceVersion();
  const confirm = useConfirm();
  const headingId = useId();
  const [manual, setManual] = useState<(Evaluation & { at: number; startSeq: number }) | null>(null);
  const guided = active.mode === "guided";

  // Guided mode re-checks on every lab or file change (slow checks wait for "Check everything").
  const live = useMemo<Evaluation | null>(() => {
    void wsVersion;
    if (!guided || world.learning?.active?.exerciseId !== active.exerciseId) return null;
    try {
      return engine.checkExercise(labFilesFrom(workspace), false);
    } catch {
      return null;
    }
  }, [world, wsVersion, guided, active.exerciseId]);

  if (!def) return null;
  const persona = personaById(def.persona);
  const details = exerciseDetails(world, def, active);
  const hints = exerciseHints(def);
  const shown = hints.slice(0, active.hintsUsed);
  const sameRun = manual && manual.startSeq === active.startSeq ? manual : null;
  const results: CriterionResult[] | null = live ? live.results.map((r) => (r.pending ? (sameRun?.results.find((m) => m.id === r.id) ?? r) : r)) : (sameRun?.results ?? null);
  const required = results?.filter((r) => !r.optional) ?? [];
  const met = required.filter((r) => r.passed).length;
  const nowMs = engine.now();

  const checkAll = () => {
    try {
      const ev = engine.checkExercise(labFilesFrom(workspace), true);
      setManual({ ...ev, at: Date.now(), startSeq: active.startSeq });
      const req = ev.results.filter((r) => !r.optional);
      const message = `${req.filter((r) => r.passed).length} of ${req.length} required criteria met.`;
      toast.message(message);
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const hint = async () => {
    if (!guided) {
      const ok = await confirm({ title: "Use a hint?", description: `This is an assessment: each hint takes ${HINT_PENALTY} points off your score.`, confirmLabel: `Show hint (-${HINT_PENALTY})` });
      if (!ok) return;
    }
    labAction(() => engine.revealExerciseHint(), { message: `Hint ${active.hintsUsed + 1} of ${hints.length} shown`, command: "Get-LabExerciseHint" });
  };

  const submit = async () => {
    const ok = await confirm({
      title: `Submit "${def.title}"?`,
      description: "Every criterion is checked against the lab now, including slow checks, and the attempt is recorded with a review. You can try the exercise again afterwards.",
      confirmLabel: "Submit",
    });
    if (!ok) return;
    try {
      const attempt = engine.submitExercise(labFilesFrom(workspace));
      const message = `${def.title}: ${attempt.outcome === "passed" ? "passed" : "not passed"}, ${attempt.score} points.`;
      (attempt.outcome === "passed" ? toast.success : toast.error)(message, { description: "PowerShell: Submit-LabExercise" });
      useUiStore.getState().announce(message);
      onFinished(attempt.id);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const abandon = async () => {
    const ok = await confirm({ title: `Abandon "${def.title}"?`, description: "The attempt is recorded as abandoned with no score. The lab stays as it is now.", confirmLabel: "Abandon", destructive: true });
    if (!ok) return;
    try {
      const attempt = engine.abandonExercise(labFilesFrom(workspace));
      toast.message(`${def.title} abandoned.`, { description: "PowerShell: Stop-LabExercise" });
      onFinished(attempt.id);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <section id={ACTIVE_EXERCISE_ID} tabIndex={-1} aria-labelledby={headingId} className="scroll-mt-4 space-y-4 rounded-lg border border-sky-700/30 bg-card p-4 shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-sky-400/30">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="mr-auto text-lg font-semibold">
          <span className="block text-xs font-medium tracking-wide text-muted-foreground uppercase">Exercise in progress</span>
          {def.title}
        </h2>
        <StatusBadge tone="info">{MODE_LABEL[active.mode]}</StatusBadge>
        <StatusBadge tone="neutral">As {persona.label}</StatusBadge>
        <span className="text-xs text-muted-foreground">
          Started {formatDateTime(active.startedAt)} ({durationText(active.startedAt, nowMs)} ago)
        </span>
      </div>

      <p className="text-sm">{def.brief}</p>
      {details.length > 0 && (
        <dl className="grid gap-x-4 gap-y-1 rounded-md border bg-muted/40 p-3 text-sm sm:grid-cols-[max-content_1fr]">
          {details.map((d) => (
            <div key={d.label} className="contents">
              <dt className="font-medium">{d.label}</dt>
              <dd className="break-words">{d.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {engine.personaId !== def.persona && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-700/40 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-400/40 dark:bg-amber-950 dark:text-amber-100">
          <span className="min-w-0 flex-1">
            You're acting as {personaById(engine.personaId).label}. This exercise is written for {persona.label}: other personas may lack the rights it needs.
          </span>
          <Button size="sm" variant="outline" onClick={() => setPersona(def.persona)}>
            Switch to {persona.label}
          </Button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-2">
          {guided ? (
            <>
              <h3 className="text-sm font-semibold">Steps</h3>
              <ol className="space-y-3">
                {def.steps.map((s, i) => {
                  const done = results ? stepDone(s, results) : false;
                  return (
                    <li key={s.title} className={cn("space-y-1.5 rounded-md border p-3", done && "border-emerald-700/40 bg-emerald-50/60 dark:border-emerald-400/30 dark:bg-emerald-950/40")}>
                      <div className="flex items-start gap-2">
                        {done ? <CheckCircle2Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" /> : <CircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                        <p className="min-w-0 text-sm">
                          <span className="font-medium">
                            {i + 1}. {s.title}
                          </span>
                          {done && <span className="sr-only"> (done)</span>}
                          <span className="block text-muted-foreground">{s.body}</span>
                        </p>
                      </div>
                      {(s.commands ?? []).map((c) => (
                        <CommandLine key={c} command={fillPlaceholders(c, active.context)} />
                      ))}
                      {s.gui && <p className="text-xs text-muted-foreground">In the lab: {s.gui}</p>}
                    </li>
                  );
                })}
              </ol>
            </>
          ) : (
            <>
              <h3 className="text-sm font-semibold">Required outcome</h3>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {def.requiredOutcome.map((o) => (
                  <li key={o}>{o}</li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Assessment mode: no steps. Use any page or the console; the checks read the lab's state and the audit log, not what you typed.</p>
            </>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="mr-auto text-sm font-semibold">Criteria</h3>
              {results && (
                <StatusBadge tone={met === required.length ? "success" : "warning"}>
                  {met} of {required.length} required met
                </StatusBadge>
              )}
            </div>
            {results ? (
              <ul className="space-y-2" aria-live="polite">
                {results.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-start gap-2 text-sm">
                    <StatusBadge tone={criterionTone(r)}>{criterionLabel(r)}</StatusBadge>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{r.label}</span>
                      {r.optional && <span className="text-muted-foreground"> (optional)</span>}
                      <span className="block break-words text-muted-foreground">{r.evidence}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Not checked yet. "Check everything" tests the lab against each criterion; it doesn't cost points.</p>
            )}
            {sameRun && <p className="text-xs text-muted-foreground">Last full check: {new Date(sameRun.at).toLocaleTimeString("en-GB")}</p>}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="mr-auto text-sm font-semibold">Hints</h3>
              <span className="text-xs text-muted-foreground">
                {shown.length} of {hints.length} shown{!guided && shown.length ? `, -${shown.length * HINT_PENALTY} points` : ""}
              </span>
            </div>
            {shown.length > 0 && (
              <ol className="list-decimal space-y-1 pl-5 text-sm">
                {shown.map((h) => (
                  <li key={h} className="break-words whitespace-pre-wrap">
                    {fillPlaceholders(h, active.context)}
                  </li>
                ))}
              </ol>
            )}
            <Button size="sm" variant="outline" disabled={shown.length >= hints.length} onClick={hint}>
              <LightbulbIcon aria-hidden="true" />
              {shown.length >= hints.length ? "No more hints" : guided ? "Show a hint" : `Show a hint (-${HINT_PENALTY})`}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-3">
        <Button onClick={checkAll} variant="outline">
          <ListChecksIcon aria-hidden="true" />
          Check everything
        </Button>
        <Button onClick={submit}>
          <SendIcon aria-hidden="true" />
          Submit
        </Button>
        <Button onClick={abandon} variant="ghost" className="ml-auto">
          <SquareIcon aria-hidden="true" />
          Abandon
        </Button>
      </div>
    </section>
  );
}
