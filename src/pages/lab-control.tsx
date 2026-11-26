import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { ArchiveIcon, ScrollTextIcon } from "lucide-react";
import { PersonCombobox } from "@/components/directory/directory-dialogs";
import { LiveStatus } from "@/components/live-status";
import { EmptyState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import type { EndpointFaultKind, FaultKind, InfraFaultKind } from "@/lab/engine";
import { managedComputers } from "@/lab/endpoints";
import { firewallRulesOf, hostRole, isOnline, isServerRole, servicesOf } from "@/lab/infra";
import { canWorkTickets, personaAccount, personaRights, PERSONAS, RIGHT_LABELS, type Right } from "@/lab/permissions";
import type { AuditOutcome, AuditSource } from "@/lab/types";
import { errorText, labAction } from "@/lib/lab-actions";
import { formatDateTime, formatRelative, plural } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { OUTCOME_TONE } from "@/lib/tone";
import { engine, session, useWorld } from "@/state/lab";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function Panel({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`min-w-0 space-y-3 rounded-lg border bg-card p-4 [&_form>*]:min-w-0 [&_[data-slot=select-trigger]]:min-w-0 ${className ?? ""}`}>
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function SnapshotsPanel() {
  useWorld();
  const confirm = useConfirm();
  const id = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [listing, setListing] = useState(() => engine.listSnapshots());
  const [savedCount, setSavedCount] = useState(0);
  const { items, error: loadError } = listing;
  const refresh = () => setListing(engine.listSnapshots());
  const nowMs = Date.now();

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      engine.saveSnapshot(name);
      setName("");
      setError(null);
      refresh();
      setSavedCount((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const restore = async (snapshotId: string, snapshotName: string) => {
    const ok = await confirm({
      title: `Restore '${snapshotName}'?`,
      description: "The current directory, tickets and audit log are replaced by the snapshot. Save a snapshot first if you want to keep the current state.",
      confirmLabel: "Restore snapshot",
      destructive: true,
    });
    if (!ok) return;
    if (labAction(() => engine.restoreSnapshot(snapshotId), { message: `Restored snapshot '${snapshotName}'.` })) session.interp.refreshIdentity();
  };

  const remove = async (snapshotId: string, snapshotName: string) => {
    const ok = await confirm({ title: `Delete snapshot '${snapshotName}'?`, confirmLabel: "Delete snapshot", destructive: true });
    if (!ok) return;
    if (labAction(() => engine.deleteSnapshot(snapshotId), { message: `Deleted snapshot '${snapshotName}'.` })) refresh();
  };

  return (
    <Panel title="Snapshots">
      <form onSubmit={save} className="flex flex-wrap items-end gap-2">
        <div className="grid min-w-[12rem] flex-1 gap-1.5">
          <Label htmlFor={id}>Snapshot name</Label>
          <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" aria-describedby={`${id}-hint`} />
        </div>
        <Button type="submit" disabled={!name.trim()}>
          Save snapshot
        </Button>
        <p id={`${id}-hint`} className="w-full text-xs text-muted-foreground">
          Captures the whole lab: directory, tickets, audit log and lab clock. Each snapshot uses roughly 0.5 MB of browser storage.
        </p>
      </form>
      {(error || loadError) && (
        <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
          {error ?? loadError}
        </p>
      )}
      {items.length === 0 ? (
        <EmptyState icon={ArchiveIcon} title="No snapshots yet" className="py-6" action={<span className="text-sm">Name one above to save the current lab.</span>} />
      ) : (
        <ul className="divide-y rounded-md border">
          {[...items].reverse().map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block font-medium break-words">{s.name}</span>
                <span className="block text-xs">
                  Saved {formatRelative(s.createdAt, nowMs)} · {plural(s.counts.users, "user")}, {plural(s.counts.groups, "group")}, {plural(s.counts.computers, "computer")} · {Math.round(s.bytes / 1024).toLocaleString("en-GB")} KB
                </span>
              </span>
              <Button size="sm" variant="outline" onClick={() => void restore(s.id, s.name)}>
                Restore<span className="sr-only"> {s.name}</span>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void remove(s.id, s.name)}>
                Delete<span className="sr-only"> {s.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <LiveStatus>{savedCount > 0 ? `Snapshot saved. Save ${savedCount} completed.` : ""}</LiveStatus>
    </Panel>
  );
}

function BaselinePanel() {
  const world = useWorld();
  const confirm = useConfirm();
  const reset = async () => {
    const ok = await confirm({
      title: "Reset the lab to its baseline?",
      description: "The directory, tickets, audit log and lab clock return to the seeded baseline. Snapshots and C:\\Lab scripts are kept.",
      confirmLabel: "Reset lab",
      destructive: true,
    });
    if (!ok) return;
    if (labAction(() => engine.resetLab(), { message: "Lab reset to the baseline." })) {
      session.interp.refreshIdentity();
      useUiStore.getState().selectContainer("ou-staff");
    }
  };
  return (
    <Panel title="Baseline">
      <p className="text-sm">
        Seed <span className="ns-mono">{world.seed}</span>: the same seed always builds the same {Object.keys(world.users).length.toLocaleString("en-GB")}-account
        directory, file shares and scenario.
      </p>
      <Button variant="destructive" onClick={() => void reset()}>
        Reset lab
      </Button>
    </Panel>
  );
}

function ClockPanel() {
  const world = useWorld();
  const offset = world.clockOffsetMs;
  const advance = (ms: number, label: string) => labAction(() => engine.advanceClock(ms), { message: `Lab clock advanced ${label}.` });
  return (
    <Panel title="Lab clock">
      <p className="text-sm">
        <span className="font-medium">{formatDateTime(engine.now())}</span>
        {offset > 0 ? ` (${Math.round(offset / HOUR).toLocaleString("en-GB")} hours ahead of real time)` : " (real time)"}. Password age, account expiry and lockouts follow this clock.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => advance(HOUR, "1 hour")}>
          +1 hour
        </Button>
        <Button size="sm" variant="outline" onClick={() => advance(DAY, "1 day")}>
          +1 day
        </Button>
        <Button size="sm" variant="outline" onClick={() => advance(7 * DAY, "7 days")}>
          +7 days
        </Button>
        <Button size="sm" variant="outline" onClick={() => advance(91 * DAY, "91 days")}>
          +91 days
        </Button>
        <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => labAction(() => engine.resetClock(), { message: "Lab clock returned to real time." })}>
          Return to real time
        </Button>
      </div>
    </Panel>
  );
}

const FAULTS: { kind: FaultKind; label: string }[] = [
  { kind: "lockout", label: "Lock the account out (failed sign-ins)" },
  { kind: "expirePassword", label: "Age the password past the maximum" },
  { kind: "disable", label: "Disable the account" },
  { kind: "removeRoleGroup", label: "Silently remove it from its role group" },
];

function FaultPanel() {
  const world = useWorld();
  const id = useId();
  const [userId, setUserId] = useState<string | null>(null);
  const [kind, setKind] = useState<FaultKind>("lockout");
  const inject = (event: FormEvent) => {
    event.preventDefault();
    if (!userId) return;
    try {
      const message = engine.injectFault(kind, userId);
      toast.success(message);
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Panel title="Fault injection">
      <form onSubmit={inject} className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-user`}>Account</Label>
          <PersonCombobox id={`${id}-user`} world={world} value={userId} onChange={setUserId} emptyLabel="Choose an account" allowNone={false} />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Fault</legend>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as FaultKind)} className="gap-2">
            {FAULTS.map((f) => (
              <div key={f.kind} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${f.kind}`} value={f.kind} />
                <Label htmlFor={`${id}-${f.kind}`} className="font-normal">
                  {f.label}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!userId} aria-describedby={!userId ? `${id}-need` : undefined}>
            Inject fault
          </Button>
          {!userId && (
            <span id={`${id}-need`} className="text-xs">
              Choose an account first.
            </span>
          )}
        </div>
      </form>
    </Panel>
  );
}

const INFRA_FAULTS: { kind: InfraFaultKind; label: string }[] = [
  { kind: "crashService", label: "Crash a running service" },
  { kind: "disableRule", label: "Disable a firewall rule (as Group Policy)" },
  { kind: "breakDns", label: "Point its DNS record at a wrong address" },
  { kind: "offline", label: "Take it off the network" },
  { kind: "online", label: "Bring it back on the network" },
];

function InfraFaultPanel() {
  const world = useWorld();
  const id = useId();
  const hosts = Object.values(world.computers)
    .filter((c) => isServerRole(hostRole(c)) || c.cn === "NS-ADM01")
    .sort((a, b) => a.cn.localeCompare(b.cn));
  const [computerId, setComputerId] = useState(hosts[0]?.id ?? "");
  const [kind, setKind] = useState<InfraFaultKind>("crashService");
  const [detail, setDetail] = useState("");
  const running = servicesOf(world, computerId).filter((s) => s.status === "Running" && !s.noStop);
  const rules = firewallRulesOf(world, computerId).filter((r) => r.enabled && r.action === "Allow");
  const needsDetail = kind === "crashService" || kind === "disableRule";
  const options = kind === "crashService" ? running.map((s) => ({ value: s.name, label: `${s.displayName} (${s.name})` })) : rules.map((r) => ({ value: r.id, label: r.displayName }));
  const chosen = options.some((o) => o.value === detail) ? detail : (options[0]?.value ?? "");
  const online = isOnline(world, computerId);
  const inject = (event: FormEvent) => {
    event.preventDefault();
    try {
      const message = engine.injectInfraFault(kind, computerId, needsDetail ? chosen : undefined);
      toast.success(message);
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Panel title="Infrastructure faults">
      <form onSubmit={inject} className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-host`}>Computer</Label>
          <Select value={computerId} onValueChange={setComputerId}>
            <SelectTrigger id={`${id}-host`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {hosts.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.cn}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Fault</legend>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as InfraFaultKind)} className="gap-2">
            {INFRA_FAULTS.map((f) => (
              <div key={f.kind} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${f.kind}`} value={f.kind} />
                <Label htmlFor={`${id}-${f.kind}`} className="font-normal">
                  {f.label}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        {needsDetail && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-detail`}>{kind === "crashService" ? "Service" : "Rule"}</Label>
            <Select value={chosen} onValueChange={setDetail}>
              <SelectTrigger id={`${id}-detail`} className="w-full" disabled={options.length === 0}>
                <SelectValue placeholder="Nothing to choose" />
              </SelectTrigger>
              <SelectContent position="popper" className="max-h-72">
                {options.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={(needsDetail && !chosen) || (kind === "online" && online) || (kind === "offline" && !online)}>
            Inject fault
          </Button>
          {kind === "online" && online && <span className="text-xs">It's already on the network.</span>}
          {kind === "offline" && !online && <span className="text-xs">It's already off the network.</span>}
        </div>
      </form>
    </Panel>
  );
}

const ENDPOINT_FAULTS: { kind: EndpointFaultKind; label: string }[] = [
  { kind: "bitlocker", label: "Suspend BitLocker until resumed (a firmware tool forgot to resume it)" },
  { kind: "realtime", label: "Turn off Defender real-time protection (a local admin did)" },
  { kind: "disk", label: "Fill the disk (Delivery Optimization cache grows)" },
  { kind: "registry", label: "Change the HR Client's ServerUrl locally" },
];

function EndpointFaultPanel() {
  const world = useWorld();
  const id = useId();
  const devices = managedComputers(world);
  const [computerId, setComputerId] = useState(devices[0]?.id ?? "");
  const [kind, setKind] = useState<EndpointFaultKind>("bitlocker");
  const inject = (event: FormEvent) => {
    event.preventDefault();
    try {
      const message = engine.injectEndpointFault(kind, computerId);
      toast.success(message);
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Panel title="Endpoint faults">
      <form onSubmit={inject} className="grid gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-dev`}>Managed device</Label>
          <Select value={computerId} onValueChange={setComputerId}>
            <SelectTrigger id={`${id}-dev`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              {devices.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.cn}
                  {c.description ? ` (${c.description.replace(/^Assigned to /, "")})` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Fault</legend>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as EndpointFaultKind)} className="gap-2">
            {ENDPOINT_FAULTS.map((f) => (
              <div key={f.kind} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${f.kind}`} value={f.kind} />
                <Label htmlFor={`${id}-${f.kind}`} className="font-normal">
                  {f.label}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!computerId}>
            Inject fault
          </Button>
          <span className="text-xs">Intune sees device changes at the next check-in (every 8 hours, or a sync).</span>
        </div>
      </form>
    </Panel>
  );
}

const CLOUD_FAULTS = [
  { kind: "disableConnector", label: "Disable the AD DS connector account (sync cycles stop with no-start-credentials)" },
  { kind: "schedulerOff", label: "Turn the Entra Connect scheduler off (changes stop reaching Entra ID)" },
  { kind: "deallocateWeb", label: "Deallocate vm-careers-web-01 (an auto-shutdown schedule fired)" },
] as const;

function CloudFaultPanel() {
  const id = useId();
  const [kind, setKind] = useState<(typeof CLOUD_FAULTS)[number]["kind"]>("disableConnector");
  const inject = (event: FormEvent) => {
    event.preventDefault();
    try {
      const message = kind === "deallocateWeb" ? engine.azure.injectAzureFault("deallocateWeb") : engine.entra.injectCloudFault(kind);
      toast.success(message);
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };
  return (
    <Panel title="Hybrid and Azure faults">
      <form onSubmit={inject} className="grid gap-3">
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">Fault</legend>
          <RadioGroup value={kind} onValueChange={(v) => setKind(v as typeof kind)} className="gap-2">
            {CLOUD_FAULTS.map((f) => (
              <div key={f.kind} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${f.kind}`} value={f.kind} />
                <Label htmlFor={`${id}-${f.kind}`} className="font-normal">
                  {f.label}
                </Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <p className="text-xs">Stopping the ADSync service or taking NS-SYNC01 off the network is under Infrastructure faults.</p>
        <div>
          <Button type="submit">Inject fault</Button>
        </div>
      </form>
    </Panel>
  );
}

const RIGHTS = Object.keys(RIGHT_LABELS).filter((r) => r !== "servicedesk.work") as Right[];

function RightsPanel() {
  const world = useWorld();
  const matrix = PERSONAS.map((p) => {
    const grants = personaRights(world, p.id);
    const account = personaAccount(world, p.id);
    return {
      persona: p,
      scopesFor: (right: Right) =>
        grants
          .filter((g) => g.rights.includes(right))
          .map((g) => (g.scopeId === "domain" ? "Whole domain" : (world.containers[g.scopeId]?.name ?? g.scopeId))),
      tickets: account ? canWorkTickets(world, account.id) : false,
      protectedObjects: grants.some((g) => g.scopeId === "domain"),
      active: engine.personaId === p.id,
    };
  });
  return (
    <Panel title="Personas and delegated rights">
      <div role="region" aria-labelledby="rights-caption" tabIndex={0} className="overflow-x-auto rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Table className="text-xs">
          <caption id="rights-caption" className="sr-only">
            Rights each persona holds, and where
          </caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-48">
                Right
              </TableHead>
              {matrix.map((m) => (
                <TableHead key={m.persona.id} scope="col" className="h-auto min-w-[7.5rem] py-2 align-bottom whitespace-normal">
                  <span className="block font-semibold">{m.persona.label}</span>
                  <span className="ns-mono block font-normal">{m.persona.sam}</span>
                  {m.active && <StatusBadge tone="info">Acting</StatusBadge>}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {RIGHTS.map((right) => (
              <TableRow key={right}>
                <TableHead scope="row" className="h-auto py-1.5 font-medium whitespace-normal">
                  {RIGHT_LABELS[right]}
                </TableHead>
                {matrix.map((m) => {
                  const scopes = m.scopesFor(right);
                  return (
                    <TableCell key={m.persona.id} className="py-1.5 align-top whitespace-normal">
                      {scopes.length ? scopes.join(", ") : "No"}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
            <TableRow>
              <TableHead scope="row" className="h-auto py-1.5 font-medium whitespace-normal">
                Change protected admin accounts and groups
              </TableHead>
              {matrix.map((m) => (
                <TableCell key={m.persona.id} className="py-1.5 whitespace-normal">
                  {m.protectedObjects ? "Yes" : "No"}
                </TableCell>
              ))}
            </TableRow>
            <TableRow>
              <TableHead scope="row" className="h-auto py-1.5 font-medium whitespace-normal">
                {RIGHT_LABELS["servicedesk.work"]}
              </TableHead>
              {matrix.map((m) => (
                <TableCell key={m.persona.id} className="py-1.5 whitespace-normal">
                  {m.tickets ? "Yes" : "No"}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </Panel>
  );
}

const SOURCES: AuditSource[] = ["Directory UI", "PowerShell", "Python", "Infrastructure as code", "Infrastructure", "Entra admin center", "Azure portal", "Intune admin center", "Intune management extension", "Entra Connect", "Service Desk", "JML assistant", "Scheduled task", "Lab Control", "JML automation", "Baseline"];
const OUTCOMES: AuditOutcome[] = ["Success", "Denied", "Failed"];
const AUDIT_PAGE = 50;

function AuditPanel() {
  const world = useWorld();
  const id = useId();
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");
  const [outcome, setOutcome] = useState("all");
  const [page, setPage] = useState(0);
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return world.audit
      .filter((e) => (source === "all" || e.source === source) && (outcome === "all" || e.outcome === outcome))
      .filter((e) => !q || [e.operation, e.target, e.actor, e.message].some((f) => f.toLowerCase().includes(q)))
      .reverse();
  }, [world, query, source, outcome]);
  const pages = Math.max(1, Math.ceil(entries.length / AUDIT_PAGE));
  const current = Math.min(page, pages - 1);
  const shown = entries.slice(current * AUDIT_PAGE, (current + 1) * AUDIT_PAGE);

  return (
    <Panel title="Audit log">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-[12rem] flex-1 gap-1.5">
          <Label htmlFor={`${id}-q`}>Search</Label>
          <Input
            id={`${id}-q`}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
            placeholder="Operation, target, actor or message"
            autoComplete="off"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-source`}>Source</Label>
          <Select
            value={source}
            onValueChange={(v) => {
              setSource(v);
              setPage(0);
            }}
          >
            <SelectTrigger id={`${id}-source`} className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All sources</SelectItem>
              {SOURCES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-outcome`}>Outcome</Label>
          <Select
            value={outcome}
            onValueChange={(v) => {
              setOutcome(v);
              setPage(0);
            }}
          >
            <SelectTrigger id={`${id}-outcome`} className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All outcomes</SelectItem>
              {OUTCOMES.map((o) => (
                <SelectItem key={o} value={o}>
                  {o}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-sm">
        {plural(entries.length, "entry", "entries")}
        {world.auditTrimmed > 0 ? ` · the oldest ${world.auditTrimmed.toLocaleString("en-GB")} were trimmed (the log keeps 1,500)` : ""}
      </p>
      {entries.length === 0 ? (
        <EmptyState
          icon={ScrollTextIcon}
          title="No entries match"
          className="py-6"
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setQuery("");
                setSource("all");
                setOutcome("all");
              }}
            >
              Clear filters
            </Button>
          }
        />
      ) : (
        <Table aria-label="Audit entries, newest first" className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Time</TableHead>
              <TableHead scope="col">Operation</TableHead>
              <TableHead scope="col">Outcome</TableHead>
              <TableHead scope="col" className="hidden md:table-cell">
                Actor
              </TableHead>
              <TableHead scope="col">Details</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((e) => (
              <TableRow key={e.seq}>
                <TableCell className="py-1.5 align-top">
                  <time dateTime={e.at}>{formatDateTime(e.at)}</time>
                </TableCell>
                <TableHead scope="row" className="ns-mono h-auto py-1.5 align-top font-medium whitespace-normal">
                  {e.operation}
                  <span className="block font-sans font-normal break-all">{e.target}</span>
                </TableHead>
                <TableCell className="py-1.5 align-top">
                  <StatusBadge tone={OUTCOME_TONE[e.outcome]}>{e.outcome}</StatusBadge>
                </TableCell>
                <TableCell className="hidden py-1.5 align-top whitespace-normal md:table-cell">
                  <span className="ns-mono">{e.actor}</span>
                  <span className="block">{e.source}</span>
                </TableCell>
                <TableCell className="min-w-[16rem] py-1.5 align-top whitespace-normal">
                  <span className="break-words">{e.message}</span>
                  {e.changes && e.changes.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {e.changes.map((c) => (
                        <li key={c.attribute} className="break-words">
                          <span className="font-medium">{c.attribute}</span>: {c.before || "(empty)"} → {c.after || "(empty)"}
                        </li>
                      ))}
                    </ul>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pages > 1 && (
        <nav aria-label="Audit log pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>
            Page {current + 1} of {pages}
          </span>
          <span className="flex gap-2">
            <Button size="sm" variant="outline" disabled={current === 0} onClick={() => setPage(current - 1)}>
              Newer
            </Button>
            <Button size="sm" variant="outline" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
              Older
            </Button>
          </span>
        </nav>
      )}
    </Panel>
  );
}

export function LabControlPage() {
  return (
    <div className="min-w-0 flex-1 space-y-6 p-4 md:p-6">
      <h1 className="text-xl font-semibold">Lab Control</h1>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <SnapshotsPanel />
        <div className="min-w-0 space-y-6">
          <BaselinePanel />
          <ClockPanel />
          <FaultPanel />
          <InfraFaultPanel />
          <EndpointFaultPanel />
          <CloudFaultPanel />
        </div>
      </div>
      <RightsPanel />
      <AuditPanel />
    </div>
  );
}
