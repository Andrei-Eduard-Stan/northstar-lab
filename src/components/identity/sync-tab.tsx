import { useId, useMemo, useState } from "react";
import { ArrowRightIcon, RefreshCwIcon } from "lucide-react";
import { Facts, Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { userBySam } from "@/lab/directory";
import { BASELINE_SYNC_SCOPE, inSyncScope, planSync, SYNC_SERVER_NAME, syncHealth, syncServerProblem, type PendingChange } from "@/lab/entra";
import { findService, isOnline } from "@/lab/infra";
import type { Container, SyncRun, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime, formatRelative } from "@/lib/lab-format";
import type { Tone } from "@/lib/tone";
import { engine } from "@/state/lab";

const SYNC = { source: "Entra Connect" } as const;
const HEALTH_TONE: Record<"Healthy" | "Warning" | "Error", Tone> = { Healthy: "success", Warning: "warning", Error: "danger" };
const CHANGE_TONE: Record<PendingChange["kind"], Tone> = { add: "success", update: "info", delete: "danger", restore: "success" };

function runTone(r: SyncRun): Tone {
  return r.status === "success" ? "success" : r.status === "completed-export-errors" ? "warning" : "danger";
}

function ouRows(world: World): { c: Container; depth: number }[] {
  const out: { c: Container; depth: number }[] = [];
  const walk = (parentId: string, depth: number) => {
    const kids = Object.values(world.containers)
      .filter((c) => c.parentId === parentId && c.kind === "ou")
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const c of kids) {
      out.push({ c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk("domain", 0);
  return out;
}

function ScopeEditor({ world }: { world: World }) {
  const id = useId();
  const saved = world.entra.sync.scope;
  const [scope, setScope] = useState<{ include: string[]; exclude: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = scope ?? saved;
  const preview: World = useMemo(() => ({ ...world, entra: { ...world.entra, sync: { ...world.entra.sync, scope: current } } }), [world, current]);
  const rows = ouRows(world);
  const toggle = (cid: string, on: boolean) => {
    const include = current.include.filter((x) => x !== cid);
    const exclude = current.exclude.filter((x) => x !== cid);
    const test: World = { ...world, entra: { ...world.entra, sync: { ...world.entra.sync, scope: { include, exclude } } } };
    if (on && !inSyncScope(test, cid)) include.push(cid);
    if (!on && inSyncScope(test, cid)) exclude.push(cid);
    setScope({ include, exclude });
  };
  const dirty = scope !== null && (scope.include.slice().sort().join() !== saved.include.slice().sort().join() || scope.exclude.slice().sort().join() !== saved.exclude.slice().sort().join());
  const save = () => {
    if (!scope) return;
    const problem = formAction(() => engine.entra.setSyncScope(scope.include, scope.exclude, SYNC), { message: "Sync scope saved. It applies on the next sync cycle." });
    setError(problem);
    if (!problem) setScope(null);
  };
  return (
    <Section title="Domain and OU filtering">
      <p className="text-sm">Only objects in ticked OUs are synchronised. Unticking an OU soft-deletes its users from Entra ID on the next cycle (restorable for 30 days). Contractors is excluded on purpose.</p>
      <fieldset className="max-h-80 space-y-1 overflow-y-auto rounded-md border p-2">
        <legend className="sr-only">OUs synchronised to Entra ID</legend>
        {rows.map(({ c, depth }) => {
          const on = inSyncScope(preview, c.id);
          return (
            <div key={c.id} className="flex items-center gap-2" style={{ paddingLeft: `${depth * 1.25}rem` }}>
              <Checkbox id={`${id}-${c.id}`} checked={on} onCheckedChange={(v) => toggle(c.id, v === true)} />
              <Label htmlFor={`${id}-${c.id}`} className="font-normal">
                {c.name}
              </Label>
            </div>
          );
        })}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!dirty} onClick={save}>
          Save scope
        </Button>
        <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setScope(null)}>
          Discard changes
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setScope({ include: BASELINE_SYNC_SCOPE.include.slice(), exclude: BASELINE_SYNC_SCOPE.exclude.slice() })}>
          Documented configuration
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-800 dark:text-red-300">
          {error}
        </p>
      )}
    </Section>
  );
}

export function SyncTab({ world }: { world: World }) {
  const nowMs = engine.now();
  const s = world.entra.sync;
  const server = world.computers[s.serverId];
  const health = syncHealth(world, nowMs);
  const serverProblem = syncServerProblem(world);
  const adsync = server ? findService(world, server.id, "ADSync") : undefined;
  const connector = userBySam(world, s.connectorSam);
  const plan = useMemo(() => planSync(world, nowMs), [world, nowMs]);
  const run = (kind: SyncRun["kind"]) =>
    labAction(() => engine.entra.runSync(kind, SYNC), { message: `${kind === "Delta" ? "Delta" : "Full"} sync cycle run on ${SYNC_SERVER_NAME}. See the run history for the result.`, command: `Invoke-Command -ComputerName ${SYNC_SERVER_NAME} { Start-ADSyncSyncCycle -PolicyType ${kind} }` });
  const toggleScheduler = () =>
    labAction(() => engine.entra.setScheduler({ enabled: !s.schedulerEnabled }, SYNC), {
      message: `Sync scheduler ${s.schedulerEnabled ? "disabled" : "enabled"}.`,
      command: `Invoke-Command -ComputerName ${SYNC_SERVER_NAME} { Set-ADSyncScheduler -SyncCycleEnabled $${s.schedulerEnabled ? "false" : "true"} }`,
    });

  return (
    <div className="space-y-6">
      <section aria-label="Synchronisation path" className="flex flex-col items-stretch gap-2 md:flex-row md:items-center">
        <div className="flex-1 rounded-md border p-3 text-sm">
          <p className="font-medium">Active Directory</p>
          <p className="ns-mono text-xs">{world.domain.dnsRoot}</p>
        </div>
        <ArrowRightIcon aria-hidden="true" className="mx-auto size-4 rotate-90 md:rotate-0" />
        <div className="flex-1 rounded-md border p-3 text-sm">
          <p className="font-medium">Entra Connect Sync</p>
          <p className="text-xs">
            {SYNC_SERVER_NAME} {server?.ipv4 ? `(${server.ipv4})` : ""}
          </p>
          <StatusBadge tone={serverProblem ? "danger" : "success"}>{serverProblem ? "Not running" : "Running"}</StatusBadge>
        </div>
        <ArrowRightIcon aria-hidden="true" className="mx-auto size-4 rotate-90 md:rotate-0" />
        <div className="flex-1 rounded-md border p-3 text-sm">
          <p className="font-medium">Microsoft Entra ID</p>
          <p className="ns-mono text-xs">{world.entra.initialDomain}</p>
        </div>
      </section>

      <Section title="Status">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={HEALTH_TONE[health.status]}>{health.status}</StatusBadge>
          <span className="text-sm">{health.detail}</span>
        </div>
        <Facts
          rows={[
            ["Sync server", server ? `${server.cn}: ${isOnline(world, server.id) ? "online" : "off the network"}, ADSync ${adsync?.status === "Running" ? "running" : "stopped"}` : "Missing"],
            ["AD DS connector account", connector ? `${world.domain.netbios}\\${connector.sam}${connector.enabled ? "" : " (disabled)"}` : `${s.connectorSam} (missing)`],
            ["Scheduler", s.schedulerEnabled ? `Every ${s.intervalMinutes} minutes` : "Disabled"],
            ["Next scheduled cycle", s.schedulerEnabled ? `${formatDateTime(s.nextRunAt)} (${formatRelative(s.nextRunAt, nowMs)})` : "None while the scheduler is off"],
            ["Last cycle", s.lastRunAt ? `${formatDateTime(s.lastRunAt)} (${formatRelative(s.lastRunAt, nowMs)})` : "Never"],
            ["Last successful cycle", s.lastSuccessAt ? `${formatDateTime(s.lastSuccessAt)} (${formatRelative(s.lastSuccessAt, nowMs)})` : "Never"],
            ["Password hash sync", s.passwordHashSync ? "On (passwords reach Entra ID within about two minutes of a change)" : "Off"],
            ["Deletion threshold", `${s.deletionThreshold} objects per run`],
            ["Source anchor", "objectGUID (as onPremisesImmutableId)"],
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => run("Delta")}>
            <RefreshCwIcon aria-hidden="true" />
            Run delta sync
          </Button>
          <Button size="sm" variant="outline" onClick={() => run("Initial")}>
            Run full sync
          </Button>
          <Button size="sm" variant="outline" onClick={toggleScheduler}>
            {s.schedulerEnabled ? "Disable scheduler" : "Enable scheduler"}
          </Button>
        </div>
        <p className="text-xs">These run on {SYNC_SERVER_NAME} as your on-premises account: Infrastructure Administrators and Domain Admins can. Lab Control can move the clock on to reach the next scheduled cycle.</p>
      </Section>

      <Section title={`Pending changes (${plan.changes.length})`}>
        <p className="text-sm">What the next cycle would change in Entra ID, from the current Active Directory and sync scope.</p>
        {plan.stopped ? (
          <p className="text-sm">{plan.stopped.message}</p>
        ) : plan.changes.length === 0 ? (
          <p className="text-sm">Entra ID is up to date with Active Directory.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {plan.changes.slice(0, 50).map((c, i) => (
              <li key={`${c.adObjectId}-${i}`} className="space-y-1 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge tone={CHANGE_TONE[c.kind]}>{c.kind === "add" ? "Add" : c.kind === "update" ? "Update" : c.kind === "delete" ? "Delete" : "Restore"}</StatusBadge>
                  <span className="font-medium break-all">{c.name}</span>
                  <span className="text-xs">{c.objectType}</span>
                </div>
                {c.attributes.length > 0 && (
                  <ul className="pl-2 text-xs">
                    {c.attributes.slice(0, 6).map((a) => (
                      <li key={a.name} className="break-words">
                        {a.name}: {a.before || "(empty)"} → {a.after || "(empty)"}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
        {plan.changes.length > 50 && <p className="text-xs">Showing 50 of {plan.changes.length} changes.</p>}
      </Section>

      <Section title={`Sync errors (${s.errors.length})`}>
        {s.errors.length === 0 ? (
          <p className="text-sm">No export errors.</p>
        ) : (
          <Table aria-label="Sync errors" className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>Object</TableHead>
                <TableHead>Error</TableHead>
                <TableHead>Detail</TableHead>
                <TableHead>First seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.errors.map((e) => (
                <TableRow key={`${e.adObjectId}-${e.attribute}`}>
                  <TableCell className="whitespace-normal">{e.objectName}</TableCell>
                  <TableCell className="whitespace-normal">
                    {e.type} ({e.attribute})
                  </TableCell>
                  <TableCell className="whitespace-normal">{e.message}</TableCell>
                  <TableCell>{formatDateTime(e.firstSeen)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      <Section title="Run history">
        <Table aria-label="Sync run history" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Started</TableHead>
              <TableHead>Run</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Changes</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {s.runs.map((r) => (
              <TableRow key={r.id}>
                <TableCell>{formatDateTime(r.start)}</TableCell>
                <TableCell>
                  {r.kind === "Initial" ? "Full" : "Delta"} ({r.trigger === "Scheduler" ? "scheduled" : r.trigger === "Manual" ? "manual" : "baseline"})
                </TableCell>
                <TableCell>
                  <StatusBadge tone={runTone(r)}>{r.status}</StatusBadge>
                </TableCell>
                <TableCell>
                  +{r.adds} ~{r.updates} −{r.deletes}
                </TableCell>
                <TableCell className="whitespace-normal">{r.message}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <ScopeEditor world={world} />
    </div>
  );
}
