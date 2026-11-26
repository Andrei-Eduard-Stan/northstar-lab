import { useId } from "react";
import { useSearchParams } from "react-router-dom";
import { ReportView } from "@/components/reports/report-view";
import { StatusBadge } from "@/components/status-badge";
import { REPORTS, reportAccess, type ReportDefinition } from "@/lab/reports";
import { cn } from "@/lib/utils";
import { engine, useWorld } from "@/state/lab";

const AREAS: ReportDefinition["area"][] = ["Identity", "Devices", "Security", "Licensing"];

export function ReportsPage() {
  const id = useId();
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const selected = REPORTS.find((r) => r.id === params.get("report")) ?? REPORTS[0];
  const select = (reportId: string) => setParams(new URLSearchParams({ report: reportId }), { replace: true });
  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Reports</h1>
        <span className="text-sm">{REPORTS.length} built-in reports over the live lab</span>
      </div>
      <p className="text-sm">Each report reads the directory, Entra ID and Intune as they are now, with your persona's rights. Download a CSV, or save it into C:\Lab to work with in scripts.</p>
      <div className="flex flex-col gap-4 lg:flex-row">
        <nav aria-labelledby={`${id}-list`} className="space-y-3 lg:w-72 lg:shrink-0">
          <h2 id={`${id}-list`} className="sr-only">
            Reports
          </h2>
          {AREAS.map((area) => (
            <div key={area} className="space-y-1">
              <h3 className="px-2 text-xs font-semibold uppercase tracking-wide">{area}</h3>
              <ul className="space-y-px">
                {REPORTS.filter((r) => r.area === area).map((r) => {
                  const allowed = reportAccess(world, engine.personaId, r).allowed;
                  return (
                    <li key={r.id}>
                      <button
                        type="button"
                        aria-current={r.id === selected.id ? "page" : undefined}
                        onClick={() => select(r.id)}
                        className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", r.id === selected.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                      >
                        <span className="min-w-0 flex-1">{r.title}</span>
                        {!allowed && <StatusBadge tone="neutral">No access</StatusBadge>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          <ReportView key={selected.id} world={world} def={selected} />
        </div>
      </div>
    </div>
  );
}
