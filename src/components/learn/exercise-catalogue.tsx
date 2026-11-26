import { useId, useMemo, useState } from "react";
import { ClockIcon, UserRoundIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EXERCISES, exerciseProgress, TRACKS } from "@/lab/learning";
import type { TrackId } from "@/lab/learning-types";
import { personaById } from "@/lab/permissions";
import type { World } from "@/lab/types";
import { exerciseStatus, LEVEL_TONE } from "@/lib/learn-ui";
import { cn } from "@/lib/utils";

/** Every exercise, grouped by track, as cards that open the exercise's details. */
export function ExerciseCatalogue({ world, onOpen }: { world: World; onOpen: (id: string) => void }) {
  const [track, setTrack] = useState<"all" | TrackId>("all");
  const progress = useMemo(() => exerciseProgress(world), [world]);
  const active = world.learning?.active ?? null;
  const selectId = useId();
  const tracks = TRACKS.filter((t) => (track === "all" || t.id === track) && EXERCISES.some((e) => e.track === t.id));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={selectId}>Track</Label>
          <Select value={track} onValueChange={(v) => setTrack(v as "all" | TrackId)}>
            <SelectTrigger id={selectId} className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All tracks ({EXERCISES.length} exercises)</SelectItem>
              {TRACKS.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.title} ({EXERCISES.filter((e) => e.track === t.id).length})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {tracks.map((t) => (
        <section key={t.id} aria-labelledby={`track-${t.id}`} className="space-y-2">
          <div>
            <h3 id={`track-${t.id}`} className="text-base font-semibold">
              {t.title}
            </h3>
            <p className="text-sm text-muted-foreground">{t.summary}</p>
          </div>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {EXERCISES.filter((e) => e.track === t.id).map((e) => {
              const status = exerciseStatus(progress.get(e.id), active?.exerciseId === e.id ? active.mode : null);
              return (
                <li key={e.id} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpen(e.id)}
                    className={cn(
                      "flex h-full w-full flex-col gap-2 rounded-lg border bg-card p-3 text-left outline-none hover:border-foreground/30 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring",
                      active?.exerciseId === e.id && "border-sky-700/50 dark:border-sky-400/50",
                    )}
                  >
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge tone={LEVEL_TONE[e.level]}>{e.level}</StatusBadge>
                      <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                    </span>
                    <span className="font-medium">{e.title}</span>
                    <span className="line-clamp-3 text-sm text-muted-foreground">{e.summary}</span>
                    <span className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <ClockIcon aria-hidden="true" className="size-3.5" />
                        {e.minutes} min
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <UserRoundIcon aria-hidden="true" className="size-3.5" />
                        {personaById(e.persona).label}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
