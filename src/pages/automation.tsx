import { useSearchParams } from "react-router-dom";
import { JmlTab } from "@/components/automation/jml-tab";
import { TasksTab } from "@/components/automation/tasks-tab";
import { ToolkitTab } from "@/components/automation/toolkit-tab";
import { StatusBadge } from "@/components/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { personaById } from "@/lab/permissions";
import { engine, useWorld } from "@/state/lab";

const TABS = [
  { value: "toolkit", label: "IT toolkit" },
  { value: "jml", label: "JML assistant" },
  { value: "tasks", label: "Scheduled tasks" },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export function AutomationPage() {
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: TabValue = TABS.some((t) => t.value === raw) ? (raw as TabValue) : "toolkit";
  const select = params.get("select");
  const go = (next: TabValue, selected?: string | null) => {
    const p = new URLSearchParams();
    p.set("tab", next);
    if (selected) p.set("select", selected);
    setParams(p, { replace: true });
  };
  const pending = world.automation.hrEvents.filter((e) => e.status !== "Completed").length;
  const failing = world.automation.tasks.filter((t) => t.history[0] && t.history[0].exitCode !== 0).length;
  const employee = engine.personaId === "employee";

  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Automation</h1>
        <StatusBadge tone={pending ? "info" : "success"}>{pending} HR events to process</StatusBadge>
        <StatusBadge tone={failing ? "danger" : "success"}>{failing} failing tasks</StatusBadge>
      </div>
      <p className="text-sm">The IT toolkit module, the joiner-mover-leaver assistant and scheduled tasks. Everything runs through the same rights and audit log as the console, as {personaById(engine.personaId).label}.</p>
      {employee ? (
        <div role="status" className="rounded-md border p-4 text-sm">
          <p className="font-medium">The automation workbench is for IT staff.</p>
          <p>An employee account has no rights to run the JML assistant or manage scheduled tasks on NS-ADM01. Switch persona in the top bar.</p>
        </div>
      ) : (
        <Tabs value={tab} onValueChange={(v) => go(v as TabValue)} className="gap-4">
          <TabsList className="h-auto flex-wrap justify-start">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="toolkit">
            <ToolkitTab />
          </TabsContent>
          <TabsContent value="jml">
            <JmlTab world={world} selectedId={tab === "jml" ? select : null} onSelect={(id) => go("jml", id)} />
          </TabsContent>
          <TabsContent value="tasks">
            <TasksTab world={world} selectedId={tab === "tasks" ? select : null} onSelect={(id) => go("tasks", id)} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
