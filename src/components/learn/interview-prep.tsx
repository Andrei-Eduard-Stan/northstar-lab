import { ArrowRightIcon, ClockIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { INTERVIEW_PHASES } from "@/lab/interview-prep";
import { exerciseById, exerciseProgress } from "@/lab/learning";
import type { World } from "@/lab/types";
import { exerciseStatus } from "@/lib/learn-ui";

/** A curated sequence, not a new grading system or a duplicate track. */
export function InterviewPrep({ world, onOpen }: { world: World; onOpen: (id: string) => void }) {
  const progress = exerciseProgress(world);
  const active = world.learning?.active;
  return (
    <div className="space-y-5">
      <div className="space-y-1 rounded-md border bg-card p-4">
        <h2 className="text-base font-semibold">IT Operations interview practice</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">
          A short, ordered path using the existing simulator. Begin with the first pass if you have an interview this week.
          Complete an exercise, review the evidence, then export the attempt to Markdown for Obsidian or JSON for a ChatGPT review.
        </p>
        <p className="text-xs text-muted-foreground">Practice scenarios only. Not official Jane Street interview content; a simulated pass does not establish production competence.</p>
      </div>
      {INTERVIEW_PHASES.map((phase, index) => {
        const defs = phase.exercises.map((item) => ({ item, def: exerciseById(item.exerciseId) })).filter((v) => v.def !== undefined);
        const completed = defs.filter(({ def }) => {
          const p = progress.get(def!.id);
          return Boolean(p?.passedAssessment || p?.passedGuided);
        }).length;
        const minutes = defs.reduce((sum, { def }) => sum + (def?.minutes ?? 0), 0);
        return (
          <section key={phase.id} className="space-y-3" aria-labelledby={`interview-${phase.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-1">
                <h3 id={`interview-${phase.id}`} className="font-semibold">{index + 1}. {phase.title}</h3>
                <p className="max-w-3xl text-sm text-muted-foreground">{phase.description}</p>
              </div>
              <span className="text-xs text-muted-foreground">{completed}/{defs.length} complete · ~{minutes} min</span>
            </div>
            <div className="grid gap-2">
              {defs.map(({ item, def }) => {
                if (!def) return null;
                const status = exerciseStatus(progress.get(def.id), active?.exerciseId === def.id ? active.mode : null);
                return (
                  <div key={item.exerciseId} className="flex flex-wrap items-start gap-3 rounded-md border bg-card p-3 sm:flex-nowrap">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{def.title}</span>
                        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><ClockIcon aria-hidden="true" className="size-3" />{def.minutes} min</span>
                      </div>
                      <p className="text-sm text-muted-foreground">{item.why}</p>
                      <p className="text-sm"><span className="font-medium">Interview follow-up:</span> {item.interviewQuestion}</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => onOpen(def.id)}>
                      Open exercise <ArrowRightIcon aria-hidden="true" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
