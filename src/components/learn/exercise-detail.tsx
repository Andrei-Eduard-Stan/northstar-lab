import { useRef, type ReactNode } from "react";
import { GraduationCapIcon, PlayIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useStartExercise } from "@/hooks/use-start-exercise";
import { exerciseById, exerciseProgress, TRACKS } from "@/lab/learning";
import { personaById } from "@/lab/permissions";
import type { World } from "@/lab/types";
import { exerciseStatus, focusActiveExercise, LEVEL_TONE } from "@/lib/learn-ui";

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {items.map((i) => (
          <li key={i} className="break-words">
            {i}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** One exercise's card: objectives, prerequisites, starting state, outcome, concepts and the start buttons. */
export function ExerciseDetailSheet({ world, exerciseId, onClose }: { world: World; exerciseId: string | null; onClose: () => void }) {
  const def = exerciseById(exerciseId);
  const started = useRef(false);
  const start = useStartExercise(() => {
    started.current = true;
    onClose();
  });
  const active = world.learning?.active ?? null;
  const progress = def ? exerciseProgress(world).get(def.id) : undefined;
  const status = def ? exerciseStatus(progress, active?.exerciseId === def.id ? active.mode : null) : null;
  const busy = Boolean(active && def && active.exerciseId !== def.id);
  const running = Boolean(active && def && active.exerciseId === def.id);

  return (
    <Sheet open={Boolean(def)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        className="w-full sm:max-w-xl"
        onCloseAutoFocus={(event) => {
          if (!started.current) return;
          started.current = false;
          event.preventDefault();
          focusActiveExercise();
        }}
      >
        {def && status && (
          <>
            <SheetHeader className="pb-0">
              <SheetTitle className="break-words">{def.title}</SheetTitle>
              <SheetDescription className="break-words">{def.summary}</SheetDescription>
            </SheetHeader>
            <div className="space-y-4 px-4 pb-6">
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge tone="neutral">{TRACKS.find((t) => t.id === def.track)?.title ?? def.track}</StatusBadge>
                <StatusBadge tone={LEVEL_TONE[def.level]}>{def.level}</StatusBadge>
                <StatusBadge tone="neutral">{def.minutes} min</StatusBadge>
                <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
              </div>
              <p className="text-sm">
                <span className="font-medium">Persona:</span> {personaById(def.persona).label}. Starting switches you to it: its rights are part of the task.
              </p>
              <List title="Objectives" items={def.objectives} />
              <List title="Prerequisites" items={def.prerequisites} />
              <List title="Starting state" items={def.initialState} />
              <List title="Required outcome" items={def.requiredOutcome} />
              <Block title="Concepts">
                <dl className="space-y-2 text-sm">
                  {def.concepts.map((c) => (
                    <div key={c.title}>
                      <dt className="font-medium">{c.title}</dt>
                      <dd className="text-muted-foreground">{c.body}</dd>
                    </div>
                  ))}
                </dl>
              </Block>
              <Block title="Start">
                <p className="text-sm text-muted-foreground">
                  Guided shows {def.steps.length} steps and ticks them off as the lab changes. Assessment gives the brief only; each of the {def.hints.length} hints costs points. Both are judged on the lab's real state and the audit log.
                </p>
                {busy && (
                  <p role="status" className="text-sm text-amber-900 dark:text-amber-100">
                    Another exercise is in progress. Submit or abandon it first.
                  </p>
                )}
                {running ? (
                  <Button onClick={onClose}>
                    <GraduationCapIcon aria-hidden="true" />
                    Continue this exercise
                  </Button>
                ) : (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button disabled={busy} onClick={() => void start(def, "guided")}>
                      <PlayIcon aria-hidden="true" />
                      Start guided
                    </Button>
                    <Button disabled={busy} variant="outline" onClick={() => void start(def, "assessment")}>
                      <PlayIcon aria-hidden="true" />
                      Start assessment
                    </Button>
                  </div>
                )}
              </Block>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
