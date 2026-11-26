import { useSearchParams } from "react-router-dom";
import { AppsTab } from "@/components/identity/apps-tab";
import { ConditionalAccessTab, SignInsTab } from "@/components/identity/ca-signins";
import { GroupsTab, LicencesTab } from "@/components/identity/groups-licences";
import { SyncTab } from "@/components/identity/sync-tab";
import { UsersTab } from "@/components/identity/users-tab";
import { StatusBadge } from "@/components/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cloudActor, directoryRolesOf, syncHealth } from "@/lab/entra";
import { engine, useWorld } from "@/state/lab";

const TABS = [
  { value: "users", label: "Users" },
  { value: "groups", label: "Groups" },
  { value: "licences", label: "Licences" },
  { value: "ca", label: "Conditional Access" },
  { value: "signins", label: "Sign-in logs" },
  { value: "sync", label: "Entra Connect" },
  { value: "apps", label: "Apps" },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export function IdentityPage() {
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: TabValue = TABS.some((t) => t.value === raw) ? (raw as TabValue) : "users";
  const select = params.get("select");
  const go = (next: TabValue, selected?: string | null) => {
    const p = new URLSearchParams();
    p.set("tab", next);
    if (selected) p.set("select", selected);
    setParams(p, { replace: true });
  };
  const me = cloudActor(world, engine.personaId);
  const roles = me ? directoryRolesOf(world.entra, me.id) : [];
  const health = syncHealth(world, engine.now());

  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Identity</h1>
        <span className="text-sm">
          Microsoft Entra ID (simulated) · <span className="ns-mono">{world.entra.initialDomain}</span>
        </span>
        <StatusBadge tone={health.status === "Healthy" ? "success" : health.status === "Warning" ? "warning" : "danger"}>Sync {health.status.toLowerCase()}</StatusBadge>
      </div>
      <p className="text-sm">
        Signed in to the admin center as <span className="ns-mono">{me?.userPrincipalName ?? engine.cloudActorName()}</span>
        {me ? ` (${roles.length ? roles.join(", ") : "no administrator roles"})` : ": this cloud account no longer exists, so changes here are refused."}
      </p>
      <Tabs value={tab} onValueChange={(v) => go(v as TabValue)} className="gap-4">
        <TabsList className="h-auto flex-wrap justify-start">
          {TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="users">
          <UsersTab world={world} selectedId={tab === "users" ? select : null} onSelect={(id) => go("users", id)} />
        </TabsContent>
        <TabsContent value="groups">
          <GroupsTab world={world} selectedId={tab === "groups" ? select : null} onSelect={(id) => go("groups", id)} />
        </TabsContent>
        <TabsContent value="licences">
          <LicencesTab world={world} onOpenUser={(id) => go("users", id)} />
        </TabsContent>
        <TabsContent value="ca">
          <ConditionalAccessTab world={world} />
        </TabsContent>
        <TabsContent value="signins">
          <SignInsTab key={select ?? "all"} world={world} selectedUserId={tab === "signins" ? select : null} />
        </TabsContent>
        <TabsContent value="sync">
          <SyncTab world={world} />
        </TabsContent>
        <TabsContent value="apps">
          <AppsTab world={world} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
