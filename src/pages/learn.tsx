import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { ActiveExercise } from "@/components/learn/active-exercise";
import { AttemptHistory, AttemptReviewSheet } from "@/components/learn/attempt-history";
import { ExerciseCatalogue } from "@/components/learn/exercise-catalogue";
import { InterviewPrep } from "@/components/learn/interview-prep";
import { ExerciseDetailSheet } from "@/components/learn/exercise-detail";
import { StatusBadge } from "@/components/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DISCLAIMER, EXERCISES, exerciseProgress } from "@/lab/learning";
import { MODES } from "@/lib/learn-ui";
import { useWorld } from "@/state/lab";

type TabValue = "exercises" | "interview" | "history";

export function LearnPage() {
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const tab: TabValue = params.get("tab") === "history" ? "history" : params.get("tab") === "interview" ? "interview" : "exercises";
  const exerciseId = params.get("exercise");
  const attemptId = params.get("attempt");
  const active = world.learning?.active ?? null;
  const progress = useMemo(() => exerciseProgress(world), [world]);
  const passed = EXERCISES.filter((e) => progress.get(e.id)?.passedGuided || progress.get(e.id)?.passedAssessment).length;
  const attempts = world.learning?.attempts.length ?? 0;

  const go = (next: { tab?: TabValue; exercise?: string | null; attempt?: string | null }) => {
    const p = new URLSearchParams();
    const t = next.tab ?? tab;
    if (t !== "exercises") p.set("tab", t);
    if (next.exercise) p.set("exercise", next.exercise);
    if (next.attempt) p.set("attempt", next.attempt);
    setParams(p, { replace: true });
  };

  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Learn</h1>
        <StatusBadge tone={passed ? "success" : "neutral"}>
          {passed} of {EXERCISES.length} passed
        </StatusBadge>
        <StatusBadge tone={active ? "info" : "neutral"}>{active ? "1 in progress" : "None in progress"}</StatusBadge>
      </div>
      <p className="max-w-4xl text-sm">
        Practical exercises on this lab's systems. Each one sets up a starting state, and is judged on what you actually change and the actions in the audit log, never on a button you press or a phrase you type. Use the pages or the console, as you would at work.
      </p>
      <ul className="grid gap-2 sm:grid-cols-3" aria-label="Ways to use the lab">
        {MODES.map((m) => (
          <li key={m.id} className="rounded-md border bg-card p-3 text-sm">
            <span className="block font-medium">{m.title}</span>
            <span className="text-muted-foreground">{m.body}</span>
          </li>
        ))}
      </ul>

      {active && <ActiveExercise world={world} active={active} onFinished={(id) => go({ tab: "history", attempt: id })} />}

      <Tabs value={tab} onValueChange={(v) => go({ tab: v as TabValue })} className="gap-4">
        <TabsList>
          <TabsTrigger value="exercises">Exercises ({EXERCISES.length})</TabsTrigger>
          <TabsTrigger value="interview">Interview prep</TabsTrigger>
          <TabsTrigger value="history">History ({attempts})</TabsTrigger>
        </TabsList>
        <TabsContent value="exercises">
          <ExerciseCatalogue world={world} onOpen={(id) => go({ exercise: id })} />
        </TabsContent>
        <TabsContent value="interview">
          <InterviewPrep world={world} onOpen={(id) => go({ tab: "interview", exercise: id })} />
        </TabsContent>
        <TabsContent value="history">
          <AttemptHistory world={world} onOpen={(id) => go({ attempt: id })} />
        </TabsContent>
      </Tabs>

      <p className="max-w-4xl border-t pt-3 text-xs text-muted-foreground">{DISCLAIMER}</p>

      <ExerciseDetailSheet world={world} exerciseId={exerciseId} onClose={() => go({})} />
      <AttemptReviewSheet world={world} attemptId={attemptId} onClose={() => go({})} />
    </div>
  );
}
