import { useSearchParams } from "react-router-dom";
import { AppsTab, ScriptsTab, UpdatesTab } from "@/components/endpoints/apps-scripts";
import { DevicesTab } from "@/components/endpoints/devices-tab";
import { CompliancePoliciesTab, ConfigurationTab } from "@/components/endpoints/policies-tab";
import { StatusBadge } from "@/components/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { appStatuses, complianceOf, intuneRolesOf, managedComputers } from "@/lab/endpoints";
import { cloudActor } from "@/lab/entra";
import { isOnline } from "@/lab/infra";
import { engine, useWorld } from "@/state/lab";

const TABS = [
  { value: "devices", label: "Devices" },
  { value: "compliance", label: "Compliance" },
  { value: "configuration", label: "Configuration" },
  { value: "apps", label: "Apps" },
  { value: "scripts", label: "Scripts and remediations" },
  { value: "updates", label: "Windows updates" },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export function EndpointsPage() {
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: TabValue = TABS.some((t) => t.value === raw) ? (raw as TabValue) : "devices";
  const select = params.get("select");
  const go = (next: TabValue, selected?: string | null) => {
    const p = new URLSearchParams();
    p.set("tab", next);
    if (selected) p.set("select", selected);
    setParams(p, { replace: true });
  };
  const me = cloudActor(world, engine.personaId);
  const roles = me ? intuneRolesOf(world, me.id) : [];
  const read = engine.endpoints.can("devices.read");
  const devices = managedComputers(world);
  const nonCompliant = devices.filter((c) => complianceOf(world, c).state !== "Compliant").length;
  const appFailures = devices.filter((c) => appStatuses(world, c).some((a) => a.state === "Failed")).length;
  const offline = devices.filter((c) => !isOnline(world, c.id)).length;

  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Endpoints</h1>
        <span className="text-sm">Microsoft Intune (simulated) · {devices.length} managed devices</span>
        <StatusBadge tone={nonCompliant ? "danger" : "success"}>{nonCompliant} not compliant</StatusBadge>
        <StatusBadge tone={appFailures ? "warning" : "success"}>{appFailures} with app failures</StatusBadge>
        <StatusBadge tone="neutral">{offline} offline</StatusBadge>
      </div>
      <p className="text-sm">
        Signed in to the Intune admin center as <span className="ns-mono">{me?.userPrincipalName ?? engine.cloudActorName()}</span>
        {me ? ` (${roles.length ? roles.join(", ") : "no Intune role"})` : ": this cloud account no longer exists."}
        {" "}Devices check in every 8 hours of lab time, or when you sync them.
      </p>
      {!read.allowed ? (
        <div role="status" className="rounded-md border p-4 text-sm">
          <p className="font-medium">You can't open the Intune admin center as this persona.</p>
          <p>{read.reason} Switch persona in the top bar: the IT Support Analyst is a Help Desk Operator.</p>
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
          <TabsContent value="devices">
            <DevicesTab world={world} selectedId={tab === "devices" ? select : null} onSelect={(id) => go("devices", id)} />
          </TabsContent>
          <TabsContent value="compliance">
            <CompliancePoliciesTab world={world} onOpenDevice={(id) => go("devices", id)} />
          </TabsContent>
          <TabsContent value="configuration">
            <ConfigurationTab world={world} selectedId={tab === "configuration" ? select : null} onSelect={(id) => go("configuration", id)} />
          </TabsContent>
          <TabsContent value="apps">
            <AppsTab world={world} selectedId={tab === "apps" ? select : null} onSelect={(id) => go("apps", id)} onOpenDevice={(id) => go("devices", id)} />
          </TabsContent>
          <TabsContent value="scripts">
            <ScriptsTab world={world} selectedId={tab === "scripts" ? select : null} onSelect={(id) => go("scripts", id)} onOpenDevice={(id) => go("devices", id)} />
          </TabsContent>
          <TabsContent value="updates">
            <UpdatesTab world={world} onOpenDevice={(id) => go("devices", id)} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
