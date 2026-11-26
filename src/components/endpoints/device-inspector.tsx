import { useId, useMemo, useState } from "react";
import { Facts, Section } from "@/components/identity/shared";
import { EventsTab, ServicesTab } from "@/components/infra/computer-panel";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SCRIPT_STATUS_LABEL } from "@/lab/endpoint-ops";
import {
  appStatuses,
  cacheGbOf,
  complianceOf,
  deviceFacts,
  deviceRecord,
  deviceState,
  enrolledAtOf,
  evaluateCompliance,
  intuneDeviceId,
  lastScriptRun,
  osVersionLabel,
  primaryUser,
  printersOf,
  profileStatuses,
  registryView,
  scriptsForDevice,
  updateStatus,
  type HealthCheck,
} from "@/lab/endpoints";
import { isOnline } from "@/lab/infra";
import type { ComputerObject, World } from "@/lab/types";
import { APP_STATE_TONE, COMPLIANCE_LABEL, COMPLIANCE_TONE, INTUNE, PROFILE_STATE_TONE, SCRIPT_STATUS_TONE, UPDATE_TONE } from "@/lib/endpoints-ui";
import { errorText, labAction } from "@/lib/lab-actions";
import { formatDateTime, formatRelative } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { engine } from "@/state/lab";

function CheckResult({ result }: { result: HealthCheck }) {
  return (
    <div className="space-y-2 rounded-md border p-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={result.ok ? "success" : "danger"}>{result.ok ? "Passed" : "Failed"}</StatusBadge>
        <span className="min-w-0 text-sm break-words">{result.summary}</span>
      </div>
      <ol className="space-y-1 text-sm">
        {result.steps.map((s) => (
          <li key={s.label} className="flex items-start gap-2">
            <StatusBadge tone={s.ok ? "success" : "danger"}>{s.ok ? "Pass" : "Fail"}</StatusBadge>
            <span className="min-w-0 break-words">
              <span className="font-medium">{s.label}</span>: {s.detail}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function OverviewTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const now = engine.now();
  const rec = deviceRecord(world, computer.id);
  const st = deviceState(world, computer.id, now);
  const facts = deviceFacts(computer);
  const user = primaryUser(world, computer);
  const update = updateStatus(world, computer, now);
  const [check, setCheck] = useState<HealthCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => HealthCheck, label: string) => {
    try {
      const r = fn();
      setCheck(r);
      setError(null);
      useUiStore.getState().announce(`${label}: ${r.ok ? "passed" : "failed"}`);
    } catch (e) {
      setError(errorText(e));
      setCheck(null);
    }
  };
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Section title="Device">
        <Facts
          rows={[
            ["Primary user", user ? `${user.displayName ?? user.cn} (${user.sam})` : "None"],
            ["Intune device ID", <span key="id" className="ns-mono text-xs break-all">{intuneDeviceId(computer)}</span>],
            ["Enrolled", formatDateTime(enrolledAtOf(world, computer))],
            ["Last check-in", `${formatDateTime(rec?.lastCheckIn)} (${formatRelative(rec?.lastCheckIn, now)})`],
            ["Network", st.online ? `Online, ${computer.ipv4}` : "Offline"],
            ["Hardware", `${facts.manufacturer} ${facts.model}, serial ${facts.serial}`],
            ["Processor and memory", `${facts.cpu}, ${facts.ramGb} GB`],
            ["Operating system", osVersionLabel(st.osBuild)],
            ["Pending actions", rec?.pending?.length ? rec.pending.map((p) => (p.action === "remediation" ? `remediation ${p.scriptId}` : p.action)).join(", ") : "None"],
          ]}
        />
      </Section>
      <Section title="Health">
        <Facts
          rows={[
            ["Windows Update", <span key="u" className="inline-flex flex-wrap items-center gap-2"><StatusBadge tone={UPDATE_TONE[update.state]}>{update.state}</StatusBadge><span className="text-xs">{update.detail}</span></span>],
            ["Disk (C:)", `${st.freeGb.toFixed(1)} GB free of ${(facts.diskGb - 1.4).toFixed(0)} GB; Delivery Optimization cache ${cacheGbOf(world, computer).toFixed(1)} GB`],
            ["BitLocker (C:)", <StatusBadge key="b" tone={st.bitlocker === "On" ? "success" : "danger"}>{st.bitlocker === "On" ? "Protection on" : st.bitlocker === "Suspended" ? `Suspended${rec?.bitlockerRebootCount === 0 ? " until resumed" : ""}` : "Off"}</StatusBadge>],
            ["Microsoft Defender", `${st.realtime ? "Real-time protection on" : "Real-time protection OFF"}; security intelligence ${st.signaturesAgeDays} day${st.signaturesAgeDays === 1 ? "" : "s"} old${rec?.lastScanAt ? `; last scan ${formatRelative(rec.lastScanAt, now)}` : ""}`],
            ["Firewall", st.firewall ? "On" : "Off"],
          ]}
        />
      </Section>
      <Section title="User checks">
        <p className="text-sm">Run what the user runs and see which step fails. Each check is recorded in the audit log.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => run(() => engine.testHrClient(computer.id, INTUNE), "HR Client check")}>
            Test HR Client
          </Button>
          <Button size="sm" variant="outline" onClick={() => run(() => engine.testPrint(computer.id, undefined, INTUNE), "Print test")}>
            Test printing
          </Button>
        </div>
        {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
        {check && <CheckResult result={check} />}
      </Section>
    </div>
  );
}

function ComplianceTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const now = engine.now();
  const comp = complianceOf(world, computer);
  const at = comp.evaluatedAt ? Date.parse(comp.evaluatedAt) : now;
  const reported = evaluateCompliance(world, computer, at);
  const current = evaluateCompliance(world, computer, now);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={COMPLIANCE_TONE[comp.state]}>{COMPLIANCE_LABEL[comp.state]}</StatusBadge>
        <span>As Intune last evaluated it, at the check-in on {formatDateTime(comp.evaluatedAt)}.</span>
      </div>
      {reported.map((r) => (
        <Table key={r.policy.id} aria-label={`${r.policy.name} settings`} className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>{r.policy.name}</TableHead>
              <TableHead>At last check-in</TableHead>
              <TableHead>On the device now</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {r.settings.map((s) => {
              const now2 = current.find((x) => x.policy.id === r.policy.id)?.settings.find((x) => x.setting === s.setting);
              return (
                <TableRow key={s.setting}>
                  <TableCell className="whitespace-normal">{s.setting}</TableCell>
                  <TableCell className="whitespace-normal">
                    <StatusBadge tone={s.ok ? "success" : "danger"}>{s.ok ? "Compliant" : "Not compliant"}</StatusBadge> <span className="text-xs">{s.detail}</span>
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {now2 ? (
                      <>
                        <StatusBadge tone={now2.ok ? "success" : "danger"}>{now2.ok ? "OK" : "Failing"}</StatusBadge> <span className="text-xs">{now2.detail}</span>
                      </>
                    ) : null}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ))}
      <p className="text-xs">Intune only re-evaluates compliance when the device checks in (every 8 hours, or when you sync it). Conditional Access uses the last evaluated state.</p>
    </div>
  );
}

function ConfigurationTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const statuses = profileStatuses(world, computer);
  return (
    <Table aria-label="Configuration profiles on this device" className="text-sm">
      <TableHeader>
        <TableRow>
          <TableHead>Profile</TableHead>
          <TableHead>State</TableHead>
          <TableHead>Applied version</TableHead>
          <TableHead>Detail</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {statuses.map((s) => (
          <TableRow key={s.profile.id}>
            <TableCell className="font-medium whitespace-normal">{s.profile.name}</TableCell>
            <TableCell>
              <StatusBadge tone={PROFILE_STATE_TONE[s.state]}>{s.state}</StatusBadge>
            </TableCell>
            <TableCell>
              {s.applied ? `v${s.applied.version}` : "None"}
              {s.applied && s.applied.version < s.latest.version ? ` (latest v${s.latest.version})` : ""}
            </TableCell>
            <TableCell className="text-xs whitespace-normal">
              {s.state === "Conflict" ? `Conflicting setting: ${s.conflicts.map((k) => k.replace(/^(reg|svc|prn):/, "")).join(", ")}. Another profile sets a different value, so neither is applied.` : s.state === "Pending" ? "A newer version is waiting for the next check-in." : s.state === "Removal pending" ? "No longer assigned; removed at the next check-in (values already written stay)." : ""}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function AppsTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const apps = appStatuses(world, computer);
  return (
    <Table aria-label="Apps on this device" className="text-sm">
      <TableHeader>
        <TableRow>
          <TableHead>App</TableHead>
          <TableHead>Assignment</TableHead>
          <TableHead>State</TableHead>
          <TableHead>Detail</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {apps.map((a) => (
          <TableRow key={a.app.id}>
            <TableCell className="whitespace-normal">
              <span className="font-medium">{a.app.name}</span> <span className="text-xs">{a.app.version}</span>
            </TableCell>
            <TableCell>{a.intent === "none" ? "Not assigned" : a.intent === "required" ? "Required" : "Available"}</TableCell>
            <TableCell>
              <StatusBadge tone={APP_STATE_TONE[a.state]}>{a.state}</StatusBadge>
            </TableCell>
            <TableCell className="text-xs whitespace-normal">{a.error ? `${a.error}: ${a.detail ?? ""}` : a.state === "Pending" ? "Installs at the next check-in." : a.state === "Available" ? "The user can install it from Company Portal." : ""}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ScriptsTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const id = useId();
  const assigned = scriptsForDevice(world, computer);
  const onDemand = world.endpoints.scripts.filter((s) => s.kind === "remediation");
  const [scriptId, setScriptId] = useState(onDemand[0]?.id ?? "");
  const rows = [...new Set([...assigned, ...world.endpoints.scripts.filter((s) => lastScriptRun(world, computer, s))])];
  return (
    <div className="space-y-4">
      <Section title="Run a remediation now">
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-s`}>Remediation</Label>
            <Select value={scriptId} onValueChange={setScriptId}>
              <SelectTrigger id={`${id}-s`} className="w-72 max-w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {onDemand.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            size="sm"
            disabled={!scriptId}
            onClick={() => {
              let message = "";
              labAction(
                () => {
                  const r = engine.endpoints.runRemediation(computer.id, scriptId, INTUNE);
                  message = "message" in r ? r.message : "";
                },
                { message: "Remediation sent", command: `Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation -ManagedDeviceId ${computer.cn} -ScriptPolicyId ${scriptId}` },
              );
              if (message) useUiStore.getState().announce(message);
            }}
          >
            Run remediation
          </Button>
        </div>
        <p className="text-xs">Runs as SYSTEM on the device: detection, the remediation if the issue is found, then detection again. Offline devices run it at their next check-in.</p>
      </Section>
      <Table aria-label="Script results on this device" className="text-sm">
        <TableHeader>
          <TableRow>
            <TableHead>Script</TableHead>
            <TableHead>Last result</TableHead>
            <TableHead>Output</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((s) => {
            const run = lastScriptRun(world, computer, s);
            return (
              <TableRow key={s.id}>
                <TableCell className="align-top whitespace-normal">
                  <span className="font-medium">{s.name}</span>
                  <span className="block text-xs">{s.kind === "remediation" ? "Remediation" : "Platform script"} · {assigned.includes(s) ? "assigned" : "on demand"}</span>
                </TableCell>
                <TableCell className="align-top">
                  {run ? (
                    <span className="space-y-1">
                      <StatusBadge tone={SCRIPT_STATUS_TONE[run.status]}>{SCRIPT_STATUS_LABEL[run.status]}</StatusBadge>
                      <span className="block text-xs">{formatDateTime(run.at)}{run.trigger === "OnDemand" ? " (on demand)" : ""}</span>
                    </span>
                  ) : (
                    <StatusBadge tone="neutral">Not run yet</StatusBadge>
                  )}
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  {run?.detectionOutput && <pre className="ns-mono text-xs whitespace-pre-wrap">Detection: {run.detectionOutput}</pre>}
                  {run?.output && <pre className="ns-mono text-xs whitespace-pre-wrap">{run.output}</pre>}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function RegistryTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const id = useId();
  const [query, setQuery] = useState("SOFTWARE\\Northstar");
  const values = useMemo(() => registryView(world, computer), [world, computer]);
  const q = query.trim().toLowerCase();
  const shown = values.filter((v) => !q || `${v.key}\\${v.name}`.toLowerCase().includes(q)).slice(0, 80);
  return (
    <div className="space-y-3">
      <div className="grid max-w-md gap-1.5">
        <Label htmlFor={`${id}-q`}>Filter keys and values</Label>
        <Input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} spellCheck={false} />
      </div>
      <Table aria-label="Registry values" className="text-sm">
        <TableHeader>
          <TableRow>
            <TableHead>Key</TableHead>
            <TableHead>Value</TableHead>
            <TableHead>Data</TableHead>
            <TableHead>Set by</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((v) => (
            <TableRow key={`${v.key}|${v.name}`}>
              <TableCell className="ns-mono text-xs break-all whitespace-normal">{v.key}</TableCell>
              <TableCell className="ns-mono text-xs">{v.name}</TableCell>
              <TableCell className="ns-mono text-xs break-all whitespace-normal">
                {String(v.value)} <span className="text-muted-foreground">({v.type})</span>
              </TableCell>
              <TableCell className="text-xs whitespace-normal">{v.source}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs">
        {shown.length} of {values.length} values. Values from a profile are written back at every check-in, so change the profile rather than the device. Local changes: Set-ItemProperty inside Invoke-Command.
      </p>
    </div>
  );
}

function PrintersTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const printers = printersOf(world, computer);
  const [check, setCheck] = useState<HealthCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <ul className="divide-y rounded-md border text-sm">
        {printers.map((p) => (
          <li key={p.name} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="ns-mono mr-auto break-all">{p.name}</span>
            <span className="text-xs">{p.source}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                try {
                  setCheck(engine.testPrint(computer.id, p.name, INTUNE));
                  setError(null);
                } catch (e) {
                  setError(errorText(e));
                }
              }}
            >
              Test printing
            </Button>
          </li>
        ))}
        {printers.length === 0 && <li className="px-3 py-2">No printers.</li>}
      </ul>
      {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
      {check && <CheckResult result={check} />}
    </div>
  );
}

export function DeviceInspector({ world, computer }: { world: World; computer: ComputerObject }) {
  const [tab, setTab] = useState("overview");
  const comp = complianceOf(world, computer);
  const online = isOnline(world, computer.id);
  const user = primaryUser(world, computer);
  const remote = engine.endpoints.can("devices.remote");
  const act = (label: string, fn: () => { message: string; queued: boolean } | { whatIf: true }, command: string) => {
    let message = label;
    labAction(
      () => {
        const r = fn();
        if ("message" in r) message = r.message;
      },
      { message: label, command },
    );
    if (message !== label) useUiStore.getState().announce(message);
  };
  return (
    <article aria-labelledby="device-title" className="rounded-lg border bg-card">
      <div className="space-y-3 border-b p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="device-title" className="mr-auto text-lg font-semibold">
            {computer.cn}
          </h2>
          <StatusBadge tone={COMPLIANCE_TONE[comp.state]}>{COMPLIANCE_LABEL[comp.state]}</StatusBadge>
          <StatusBadge tone={online ? "success" : "neutral"}>{online ? "Online" : "Offline"}</StatusBadge>
        </div>
        <p className="text-sm break-words">
          {computer.role} · {user ? (user.displayName ?? user.cn) : "No primary user"} · {computer.location ?? "Unknown site"}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => act("Sync requested", () => engine.endpoints.sync(computer.id, INTUNE), `Sync-MgDeviceManagementManagedDevice -ManagedDeviceId ${computer.cn}`)}>
            Sync
          </Button>
          <Button size="sm" variant="outline" onClick={() => act("Restart requested", () => engine.endpoints.restart(computer.id, INTUNE), `Restart-MgDeviceManagementManagedDeviceNow -ManagedDeviceId ${computer.cn}`)}>
            Restart
          </Button>
          <Button size="sm" variant="outline" onClick={() => act("Quick scan requested", () => engine.endpoints.defender(computer.id, "quickScan", INTUNE), `Invoke-MgScanDeviceManagementManagedDeviceWindowsDefender -ManagedDeviceId ${computer.cn} -QuickScan`)}>
            Quick scan
          </Button>
          <Button size="sm" variant="outline" onClick={() => act("Security intelligence update requested", () => engine.endpoints.defender(computer.id, "signatures", INTUNE), `Update-MgDeviceManagementManagedDeviceWindowsDefenderSignature -ManagedDeviceId ${computer.cn}`)}>
            Update Defender
          </Button>
        </div>
        {!remote.allowed && <p className="text-xs">Your Intune role can't run remote actions here. {remote.reason}</p>}
      </div>
      <Tabs value={tab} onValueChange={setTab} className="gap-4 p-4">
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
          <TabsTrigger value="apps">Apps</TabsTrigger>
          <TabsTrigger value="scripts">Scripts</TabsTrigger>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="registry">Registry</TabsTrigger>
          <TabsTrigger value="printers">Printers</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <OverviewTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="compliance">
          <ComplianceTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="configuration">
          <ConfigurationTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="apps">
          <AppsTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="scripts">
          <ScriptsTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="services">
          <ServicesTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="registry">
          <RegistryTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="printers">
          <PrintersTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="events">
          <EventsTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
      </Tabs>
    </article>
  );
}
