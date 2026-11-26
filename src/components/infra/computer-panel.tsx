import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { MoreHorizontalIcon, PlusIcon, ScrollTextIcon, StethoscopeIcon } from "lucide-react";
import { LiveStatus } from "@/components/live-status";
import { EmptyState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConfirm } from "@/hooks/use-confirm";
import {
  diagnoseComputer,
  DNS_AUDIT_LOG,
  domainControllers,
  eventsFor,
  FIREWALL_LOG,
  firewallEnabled,
  firewallRulesOf,
  hostRole,
  isOnline,
  resolveName,
  ROLE_LABEL,
  servicesOf,
  STAGE_TEXT,
  subnetOf,
  type ConnectionResult,
  type EffectiveRule,
  type ServiceState,
} from "@/lab/infra";
import type { ComputerObject, StartType, World } from "@/lab/types";
import { errorText, formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { EVENT_LEVEL_TONE, HEALTH_TONE } from "@/lib/tone";
import { engine } from "@/state/lab";

const SRC = { source: "Infrastructure" } as const;

/** The PowerShell a GUI action corresponds to, run from NS-ADM01. */
function remote(c: ComputerObject, command: string): string {
  return c.cn === "NS-ADM01" ? command : `Invoke-Command -ComputerName ${c.cn} { ${command} }`;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ------------------------------------------------------------- diagnostics
function DiagnosticsTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const diagnosis = diagnoseComputer(world, computer.id, engine.now());
  const [runs, setRuns] = useState(0);
  const run = () => {
    try {
      const result = engine.diagnose(computer.id, SRC);
      setRuns((n) => n + 1);
      useUiStore.getState().announce(`Diagnostics for ${computer.cn}: ${result.status}.`);
    } catch (error) {
      useUiStore.getState().announce(errorText(error));
    }
  };
  const tone = { ok: "success", warning: "warning", error: "danger" } as const;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={run}>
          <StethoscopeIcon aria-hidden="true" />
          Run diagnostics
        </Button>
        {runs > 0 && <span className="text-xs">Recorded in the audit log ({runs} {runs === 1 ? "run" : "runs"} this visit).</span>}
      </div>
      <ul className="divide-y rounded-md border">
        {diagnosis.findings.map((f, i) => (
          <li key={`${f.check}-${i}`} className="flex flex-wrap items-start gap-2 px-3 py-2 text-sm">
            <StatusBadge tone={tone[f.severity]}>{f.severity === "ok" ? "OK" : f.severity === "warning" ? "Warning" : "Error"}</StatusBadge>
            <span className="min-w-0 flex-1">
              <span className="font-medium">{f.check}</span>
              <span className="block break-words">{f.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <LiveStatus>{runs > 0 ? `Diagnostics run ${runs} recorded: ${diagnosis.status}.` : ""}</LiveStatus>
    </div>
  );
}

// ---------------------------------------------------------------- services
export function ServicesTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const services = servicesOf(world, computer.id);
  const confirm = useConfirm();
  const act = async (s: ServiceState, action: "start" | "stop" | "restart") => {
    let force = false;
    if (action !== "start") {
      const running = s.dependents.filter((d) => services.find((x) => x.name === d)?.status === "Running");
      if (running.length > 0) {
        const ok = await confirm({
          title: `${action === "stop" ? "Stop" : "Restart"} ${running.join(", ")} too?`,
          description: `${running.join(", ")} depend${running.length === 1 ? "s" : ""} on ${s.displayName}, so ${running.length === 1 ? "it" : "they"} must stop first.`,
          confirmLabel: action === "stop" ? "Stop all" : "Restart all",
        });
        if (!ok) return;
        force = true;
      }
    }
    const verb = action === "start" ? "Started" : action === "stop" ? "Stopped" : "Restarted";
    const cmd = `${action === "start" ? "Start" : action === "stop" ? "Stop" : "Restart"}-Service ${s.name}${force ? " -Force" : ""}`;
    labAction(() => engine.controlService(computer.id, s.name, action, { ...SRC, force }), { message: `${verb} ${s.name} on ${computer.cn}.`, command: remote(computer, cmd) });
  };
  const setStart = (s: ServiceState, type: StartType) =>
    labAction(() => engine.setServiceStartType(computer.id, s.name, type, SRC), { message: `${s.name} on ${computer.cn} set to ${type}.`, command: remote(computer, `Set-Service ${s.name} -StartupType ${type}`) });

  return (
    <Table aria-label={`Services on ${computer.cn}`} className="text-sm">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Service</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">Startup type</TableHead>
          <TableHead scope="col">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {services.map((s) => {
          const problem = s.status === "Stopped" && s.startType === "Automatic";
          return (
            <TableRow key={s.name}>
              <TableHead scope="row" className="h-auto py-1.5 align-top font-normal whitespace-normal">
                <span className="block font-medium break-words">{s.displayName}</span>
                <span className="block text-xs">
                  <span className="ns-mono">{s.name}</span>
                  {s.logOnAs ? ` · logs on as ${world.domain.netbios}\\${s.logOnAs}` : ""}
                  {s.dependsOn?.length ? ` · needs ${s.dependsOn.join(", ")}` : ""}
                </span>
              </TableHead>
              <TableCell className="py-1.5 align-top">
                <StatusBadge tone={s.status === "Running" ? "success" : problem ? "danger" : "neutral"}>{s.status}</StatusBadge>
              </TableCell>
              <TableCell className="py-1.5 align-top">
                <Select value={s.startType} onValueChange={(v) => setStart(s, v as StartType)}>
                  <SelectTrigger size="sm" className="h-7 w-32" aria-label={`Startup type for ${s.displayName}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Automatic">Automatic</SelectItem>
                    <SelectItem value="Manual">Manual</SelectItem>
                    <SelectItem value="Disabled">Disabled</SelectItem>
                  </SelectContent>
                </Select>
              </TableCell>
              <TableCell className="py-1.5 align-top">
                <div className="flex flex-wrap gap-1">
                  {s.status === "Stopped" ? (
                    <Button size="sm" variant="outline" className="h-7" onClick={() => void act(s, "start")}>
                      Start<span className="sr-only"> {s.displayName}</span>
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" variant="outline" className="h-7" onClick={() => void act(s, "stop")}>
                        Stop<span className="sr-only"> {s.displayName}</span>
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7" onClick={() => void act(s, "restart")}>
                        Restart<span className="sr-only"> {s.displayName}</span>
                      </Button>
                    </>
                  )}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// ---------------------------------------------------------------- firewall
function RuleDialog({ computer, rule, onClose }: { computer: ComputerObject; rule: EffectiveRule | null; onClose: () => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [protocol, setProtocol] = useState<"TCP" | "UDP" | "ICMPv4" | "Any">("TCP");
  const [ports, setPorts] = useState("");
  const [remoteAddress, setRemote] = useState(rule?.remoteAddress ?? "Any");
  const [action, setAction] = useState<"Allow" | "Block">("Allow");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (rule) {
      const result = formAction(() => engine.setFirewallRule(computer.id, rule.id, { remoteAddress }, SRC), {
        message: `'${rule.displayName}' on ${computer.cn} now allows ${remoteAddress}.`,
        command: `Set-NetFirewallRule -DisplayName '${rule.displayName}' -RemoteAddress ${remoteAddress.split(",").map((x) => x.trim()).join(",")} -CimSession ${computer.cn}`,
      });
      setError(result);
      if (!result) onClose();
      return;
    }
    if (!name.trim()) {
      setError("Enter a name for the rule.");
      return;
    }
    const portsText = protocol === "ICMPv4" || protocol === "Any" ? "Any" : ports.trim() || "Any";
    const result = formAction(() => engine.createFirewallRule(computer.id, { displayName: name, protocol, localPorts: portsText, remoteAddress, action }, SRC), {
      message: `Created '${name.trim()}' on ${computer.cn}.`,
      command: `New-NetFirewallRule -DisplayName '${name.trim()}' -Direction Inbound -Protocol ${protocol} -LocalPort ${portsText} -RemoteAddress ${remoteAddress} -Action ${action} -CimSession ${computer.cn}`,
    });
    setError(result);
    if (!result) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{rule ? `Remote addresses for '${rule.displayName}'` : `New inbound rule on ${computer.cn}`}</DialogTitle>
          <DialogDescription>Use Any, LocalSubnet, an address, a range (10.0.0.1-10.0.0.9) or CIDR blocks, separated by commas.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          {!rule && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-name`}>Rule name</Label>
                <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-protocol`}>Protocol</Label>
                  <Select value={protocol} onValueChange={(v) => setProtocol(v as typeof protocol)}>
                    <SelectTrigger id={`${id}-protocol`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["TCP", "UDP", "ICMPv4", "Any"] as const).map((p) => (
                        <SelectItem key={p} value={p}>
                          {p}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-ports`}>Local ports</Label>
                  <Input id={`${id}-ports`} value={protocol === "ICMPv4" || protocol === "Any" ? "Any" : ports} disabled={protocol === "ICMPv4" || protocol === "Any"} onChange={(e) => setPorts(e.target.value)} placeholder="1433" className="ns-mono" autoComplete="off" />
                </div>
              </div>
            </>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-remote`}>Remote addresses</Label>
            <Input id={`${id}-remote`} value={remoteAddress} onChange={(e) => setRemote(e.target.value)} className="ns-mono" autoComplete="off" />
          </div>
          {!rule && (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">Action</legend>
              <RadioGroup value={action} onValueChange={(v) => setAction(v as "Allow" | "Block")} className="flex gap-4">
                {(["Allow", "Block"] as const).map((a) => (
                  <div key={a} className="flex items-center gap-2">
                    <RadioGroupItem id={`${id}-${a}`} value={a} />
                    <Label htmlFor={`${id}-${a}`} className="font-normal">
                      {a}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            </fieldset>
          )}
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="whitespace-normal">{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{rule ? "Save" : "Create rule"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FirewallTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const confirm = useConfirm();
  const rules = firewallRulesOf(world, computer.id);
  const on = firewallEnabled(world, computer.id);
  const [dialog, setDialog] = useState<{ rule: EffectiveRule | null } | null>(null);
  const switchId = useId();
  const setProfile = async (enabled: boolean) => {
    if (!enabled && !(await confirm({ title: `Turn off the firewall on ${computer.cn}?`, description: "Every port with a listening service becomes reachable from any network.", confirmLabel: "Turn off firewall", destructive: true }))) return;
    labAction(() => engine.setFirewallProfile(computer.id, enabled, SRC), { message: `Firewall turned ${enabled ? "on" : "off"} on ${computer.cn}.`, command: `Set-NetFirewallProfile -Enabled ${enabled ? "True" : "False"} -CimSession ${computer.cn}` });
  };
  const toggle = (r: EffectiveRule, enabled: boolean) =>
    labAction(() => engine.setFirewallRule(computer.id, r.id, { enabled }, SRC), { message: `'${r.displayName}' ${enabled ? "enabled" : "disabled"} on ${computer.cn}.`, command: `${enabled ? "Enable" : "Disable"}-NetFirewallRule -DisplayName '${r.displayName}' -CimSession ${computer.cn}` });
  const remove = async (r: EffectiveRule) => {
    if (!(await confirm({ title: `Delete '${r.displayName}'?`, description: r.builtIn ? "It's a built-in rule; resetting the lab brings it back." : undefined, confirmLabel: "Delete rule", destructive: true }))) return;
    labAction(() => engine.removeFirewallRule(computer.id, r.id, SRC), { message: `Deleted '${r.displayName}' on ${computer.cn}.`, command: `Remove-NetFirewallRule -DisplayName '${r.displayName}' -CimSession ${computer.cn}` });
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Switch id={switchId} checked={on} onCheckedChange={(v) => void setProfile(v)} />
          <Label htmlFor={switchId}>Windows Defender Firewall {on ? "on" : "off"}</Label>
        </div>
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setDialog({ rule: null })}>
          <PlusIcon aria-hidden="true" />
          New rule
        </Button>
      </div>
      <Table aria-label={`Inbound firewall rules on ${computer.cn}`} className="text-sm">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Enabled</TableHead>
            <TableHead scope="col">Rule</TableHead>
            <TableHead scope="col">Port</TableHead>
            <TableHead scope="col">Remote addresses</TableHead>
            <TableHead scope="col">Action</TableHead>
            <TableHead scope="col">
              <span className="sr-only">More</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="py-1.5 align-top">
                <Switch checked={r.enabled} onCheckedChange={(v) => toggle(r, v)} aria-label={`Enable ${r.displayName}`} />
              </TableCell>
              <TableHead scope="row" className="h-auto min-w-[12rem] py-1.5 align-top font-normal whitespace-normal">
                <span className="block font-medium break-words">{r.displayName}</span>
                <span className="block text-xs">{r.custom ? "Custom rule" : r.group}</span>
              </TableHead>
              <TableCell className="ns-mono py-1.5 align-top text-xs whitespace-normal">
                {r.protocol} {r.protocol === "ICMPv4" ? "echo" : r.localPorts}
              </TableCell>
              <TableCell className="ns-mono py-1.5 align-top text-xs whitespace-normal break-all">{r.remoteAddress}</TableCell>
              <TableCell className="py-1.5 align-top">
                <StatusBadge tone={r.action === "Allow" ? "success" : "danger"}>{r.action}</StatusBadge>
              </TableCell>
              <TableCell className="py-1 align-top">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="size-7" aria-label={`Actions for ${r.displayName}`}>
                      <MoreHorizontalIcon aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setDialog({ rule: r })}>Edit remote addresses</DropdownMenuItem>
                    <DropdownMenuItem
                      onSelect={() =>
                        labAction(() => engine.setFirewallRule(computer.id, r.id, { action: r.action === "Allow" ? "Block" : "Allow" }, SRC), {
                          message: `'${r.displayName}' now ${r.action === "Allow" ? "blocks" : "allows"} traffic.`,
                          command: `Set-NetFirewallRule -DisplayName '${r.displayName}' -Action ${r.action === "Allow" ? "Block" : "Allow"} -CimSession ${computer.cn}`,
                        })
                      }
                    >
                      Change action to {r.action === "Allow" ? "Block" : "Allow"}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => void remove(r)}>
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {dialog && <RuleDialog computer={computer} rule={dialog.rule} onClose={() => setDialog(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ events
const LOG_LABEL: Record<string, string> = { System: "System", Application: "Application", Security: "Security", [FIREWALL_LOG]: "Firewall", [DNS_AUDIT_LOG]: "DNS server audit" };
const PAGE = 25;

export function EventsTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const id = useId();
  const all = useMemo(() => eventsFor(world, computer.id), [world, computer.id]);
  const logs = Object.keys(LOG_LABEL).filter((l) => all.some((e) => e.logName === l));
  const [log, setLog] = useState("all");
  const [level, setLevel] = useState("all");
  const [page, setPage] = useState(0);
  const events = all.filter((e) => (log === "all" || e.logName === log) && (level === "all" || e.level === level));
  const pages = Math.max(1, Math.ceil(events.length / PAGE));
  const current = Math.min(page, pages - 1);
  if (all.length === 0) return <EmptyState icon={ScrollTextIcon} title={`No events recorded on ${computer.cn}`} className="py-8" />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-log`}>Log</Label>
          <Select value={log} onValueChange={(v) => { setLog(v); setPage(0); }}>
            <SelectTrigger id={`${id}-log`} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All logs</SelectItem>
              {logs.map((l) => (
                <SelectItem key={l} value={l}>
                  {LOG_LABEL[l]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-level`}>Level</Label>
          <Select value={level} onValueChange={(v) => { setLevel(v); setPage(0); }}>
            <SelectTrigger id={`${id}-level`} className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All levels</SelectItem>
              <SelectItem value="Error">Error</SelectItem>
              <SelectItem value="Warning">Warning</SelectItem>
              <SelectItem value="Information">Information</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-sm">{events.length} {events.length === 1 ? "event" : "events"}, newest first</p>
      </div>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events match these filters.</p>
      ) : (
        <Table aria-label={`Events on ${computer.cn}`} className="text-xs">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Time</TableHead>
              <TableHead scope="col">Level</TableHead>
              <TableHead scope="col">ID</TableHead>
              <TableHead scope="col">Message</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.slice(current * PAGE, (current + 1) * PAGE).map((e) => (
              <TableRow key={e.seq}>
                <TableCell className="py-1.5 align-top whitespace-normal">
                  <time dateTime={e.at}>{formatDateTime(e.at)}</time>
                </TableCell>
                <TableCell className="py-1.5 align-top">
                  <StatusBadge tone={EVENT_LEVEL_TONE[e.level]}>{e.level}</StatusBadge>
                </TableCell>
                <TableHead scope="row" className="h-auto py-1.5 align-top font-medium">
                  {e.id}
                </TableHead>
                <TableCell className="min-w-[16rem] py-1.5 align-top whitespace-normal">
                  <span className="block break-words">{e.message}</span>
                  <span className="block">
                    {e.providerName} · {LOG_LABEL[e.logName] ?? e.logName}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {pages > 1 && (
        <nav aria-label="Event pages" className="flex flex-wrap items-center justify-between gap-2 text-sm">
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
    </div>
  );
}

// ----------------------------------------------------------------- network
function NetworkTab({ world, computer }: { world: World; computer: ComputerObject }) {
  const id = useId();
  const subnet = subnetOf(world, computer.ipv4);
  const online = isOnline(world, computer.id);
  const dns = resolveName(world, computer.cn, engine.adminEndpoint(world));
  const [target, setTarget] = useState("");
  const [port, setPort] = useState("");
  const [result, setResult] = useState<ConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState(0);
  const site = subnet?.site;
  const servers = domainControllers(world).sort((a, b) => Number(subnetOf(world, b.ipv4)?.site === site) - Number(subnetOf(world, a.ipv4)?.site === site));
  const run = (event: FormEvent) => {
    event.preventDefault();
    const portNumber = port.trim() === "" ? null : Number(port);
    if (!target.trim()) return setError("Enter a computer name or address.");
    if (portNumber !== null && (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)) return setError("Ports are whole numbers from 1 to 65535.");
    try {
      setResult(engine.testNetConnection(computer.id, target.trim(), portNumber, SRC));
      setError(null);
      setRuns((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <div className="space-y-5">
      <Facts
        rows={[
          ["IPv4 address", <span className="ns-mono">{computer.ipv4 ?? "None"}</span>],
          ["Subnet", subnet ? `${subnet.name} (${subnet.cidr})` : "Unknown"],
          ["Default gateway", <span className="ns-mono">{subnet?.gateway ?? ""}</span>],
          ["DNS servers", <span className="ns-mono">{servers.map((s) => s.ipv4).join(", ")}</span>],
          ["On the network", online ? "Yes" : "No"],
          [
            "DNS record",
            dns.ok ? (
              dns.addresses.includes(computer.ipv4 ?? "") ? (
                <span>{`${computer.dnsHostName} → ${dns.addresses.join(", ")}`}</span>
              ) : (
                <StatusBadge tone="danger">{`Resolves to ${dns.addresses.join(", ")}`}</StatusBadge>
              )
            ) : (
              <StatusBadge tone="danger">{dns.error === "timeout" ? "No DNS server answered" : "No record"}</StatusBadge>
            ),
          ],
        ]}
      />
      <section aria-labelledby={`${id}-title`} className="space-y-3">
        <h3 id={`${id}-title`} className="text-sm font-semibold">
          Test a connection from {computer.cn}
        </h3>
        <form onSubmit={run} noValidate className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-[10rem] flex-1 gap-1.5">
            <Label htmlFor={`${id}-target`}>Computer or address</Label>
            <Input id={`${id}-target`} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="NS-SQL01" className="ns-mono" autoComplete="off" />
          </div>
          <div className="grid w-28 gap-1.5">
            <Label htmlFor={`${id}-port`}>TCP port</Label>
            <Input id={`${id}-port`} value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" placeholder="ping" className="ns-mono" autoComplete="off" />
          </div>
          <Button type="submit" disabled={!online}>
            Test connection
          </Button>
        </form>
        {!online && <p className="text-sm">{computer.cn} is off the network, so it can't run a test.</p>}
        {error && <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">{error}</p>}
        {result && (
          <div className="rounded-md border p-3">
            <Facts
              rows={[
                ["Target", <span className="ns-mono">{result.target}</span>],
                ["Remote address", <span className="ns-mono">{result.remoteAddress ?? "Not resolved"}</span>],
                ["Ping", result.pingSucceeded ? "Replied" : "No reply"],
                ...(result.port !== null ? ([[`TCP ${result.port}`, <StatusBadge tone={result.tcpSucceeded ? "success" : "danger"}>{result.tcpSucceeded ? "Connected" : STAGE_TEXT[result.stage]}</StatusBadge>]] as [string, ReactNode][]) : []),
              ]}
            />
          </div>
        )}
        <LiveStatus>{result ? `Test ${runs}: ${result.port === null ? (result.pingSucceeded ? "ping replied" : "no ping reply") : result.tcpSucceeded ? `TCP ${result.port} connected` : `TCP ${result.port} ${STAGE_TEXT[result.stage].toLowerCase()}`}.` : ""}</LiveStatus>
      </section>
    </div>
  );
}

// ------------------------------------------------------------------- panel
export function ComputerPanel({ world, computer }: { world: World; computer: ComputerObject }) {
  const navigate = useNavigate();
  const [tab, setTab] = useState("diagnostics");
  const diagnosis = diagnoseComputer(world, computer.id, engine.now());
  return (
    <article aria-labelledby="computer-title" className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-start gap-3 border-b p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="computer-title" className="text-lg font-semibold">
              {computer.cn}
            </h2>
            <StatusBadge tone={HEALTH_TONE[diagnosis.status]}>{diagnosis.status}</StatusBadge>
          </div>
          <p className="text-sm break-words">
            {ROLE_LABEL[hostRole(computer)]} · <span className="ns-mono">{computer.ipv4 ?? "no address"}</span> · {computer.os}
            {computer.location ? ` · ${computer.location}` : ""}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            useUiStore.getState().showInDirectory(computer.id, computer.parentId);
            navigate("/");
          }}
        >
          Open in Directory
        </Button>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="gap-4 p-4">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="diagnostics">Diagnostics</TabsTrigger>
          <TabsTrigger value="services">Services</TabsTrigger>
          <TabsTrigger value="firewall">Firewall</TabsTrigger>
          <TabsTrigger value="events">Events</TabsTrigger>
          <TabsTrigger value="network">Network</TabsTrigger>
        </TabsList>
        <TabsContent value="diagnostics">
          <DiagnosticsTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="services">
          <ServicesTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="firewall">
          <FirewallTab world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="events">
          <EventsTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
        <TabsContent value="network">
          <NetworkTab key={computer.id} world={world} computer={computer} />
        </TabsContent>
      </Tabs>
    </article>
  );
}
