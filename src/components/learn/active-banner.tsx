import { GraduationCapIcon } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { exerciseById } from "@/lab/learning";
import { MODE_LABEL } from "@/lib/learn-ui";
import { useWorld } from "@/state/lab";

/** A slim reminder under the header while an exercise runs, on every page but Learn. */
export function ActiveExerciseBanner() {
  const world = useWorld();
  const location = useLocation();
  const active = world.learning?.active;
  const def = exerciseById(active?.exerciseId);
  if (!active || !def || location.pathname.startsWith("/learn")) return null;
  return (
    <div className="flex items-center gap-2 border-b bg-sky-50 px-3 py-1.5 text-sm text-sky-950 md:px-4 dark:bg-sky-950 dark:text-sky-50">
      <GraduationCapIcon aria-hidden="true" className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 truncate">
        Exercise in progress: <span className="font-medium">{def.title}</span> ({MODE_LABEL[active.mode]})
      </p>
      <Link to="/learn" className="shrink-0 rounded-sm font-medium underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Open exercise
      </Link>
    </div>
  );
}
