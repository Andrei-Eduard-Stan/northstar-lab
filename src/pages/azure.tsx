import { useSearchParams } from "react-router-dom";
import { AccessTab, ActivityTab, GovernanceTab } from "@/components/azure/admin-tabs";
import { DeploymentsTab } from "@/components/azure/deployments-tab";
import { NetworkTab } from "@/components/azure/network-tab";
import { ResourcesTab } from "@/components/azure/resources-tab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { canRead, scopeLabel, subscriptionScope } from "@/lab/azure";
import { cloudActor, principalName } from "@/lab/entra";
import { engine, useWorld } from "@/state/lab";

const TABS = [
  { value: "resources", label: "Resources" },
  { value: "network", label: "Network" },
  { value: "deployments", label: "Deployments" },
  { value: "access", label: "Access control (IAM)" },
  { value: "governance", label: "Policy and locks" },
  { value: "activity", label: "Activity log" },
] as const;

type TabValue = (typeof TABS)[number]["value"];

export function AzurePage() {
  const world = useWorld();
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: TabValue = TABS.some((t) => t.value === raw) ? (raw as TabValue) : "resources";
  const select = params.get("select");
  const go = (next: TabValue, selected?: string | null) => {
    const p = new URLSearchParams();
    p.set("tab", next);
    if (selected) p.set("select", selected);
    setParams(p, { replace: true });
  };
  const az = world.azure;
  const me = cloudActor(world, engine.personaId);
  const sub = subscriptionScope(az);
  const access = me ? canRead(world, me.id, sub) : false;
  const owners = az.roleAssignments.filter((a) => a.scope.toLowerCase() === sub.toLowerCase() || a.scope.toLowerCase().startsWith(`${sub.toLowerCase()}/`));

  return (
    <div className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="mr-auto text-xl font-semibold">Azure</h1>
        <span className="text-sm">
          Simulated subscription · {az.subscriptionName} · <span className="ns-mono text-xs">{az.subscriptionId}</span>
        </span>
      </div>
      {!me || !access ? (
        <section aria-labelledby="az-noaccess" className="space-y-3 rounded-md border p-4">
          <h2 id="az-noaccess" className="font-semibold">
            You don't have access to any subscriptions
          </h2>
          <p className="text-sm">
            {me ? `${me.userPrincipalName} has no Azure role assignment.` : "This persona's cloud account no longer exists."} Azure access comes from role assignments (RBAC), separate from Entra ID directory roles. Switch persona to see the subscription.
          </p>
          <h3 className="text-sm font-semibold">Who has access</h3>
          <ul className="list-disc pl-5 text-sm">
            {owners.map((a) => (
              <li key={a.id}>
                {principalName(world.entra, a.principalId)}: {a.role} at {scopeLabel(az, a.scope)}
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Tabs value={tab} onValueChange={(v) => go(v as TabValue)} className="gap-4">
          <TabsList className="h-auto flex-wrap justify-start">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="resources">
            <ResourcesTab world={world} userId={me.id} selected={tab === "resources" ? select : null} onSelect={(id) => go("resources", id)} />
          </TabsContent>
          <TabsContent value="network">
            <NetworkTab world={world} userId={me.id} onOpen={(id) => go("resources", id)} />
          </TabsContent>
          <TabsContent value="deployments">
            <DeploymentsTab world={world} userId={me.id} />
          </TabsContent>
          <TabsContent value="access">
            <AccessTab world={world} userId={me.id} />
          </TabsContent>
          <TabsContent value="governance">
            <GovernanceTab world={world} userId={me.id} />
          </TabsContent>
          <TabsContent value="activity">
            <ActivityTab world={world} userId={me.id} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
