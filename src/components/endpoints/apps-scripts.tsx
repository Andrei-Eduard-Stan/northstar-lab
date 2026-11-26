import { useId, useMemo, useState, type FormEvent } from "react";
import { Facts, Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { SCRIPT_STATUS_LABEL } from "@/lab/endpoint-ops";
import { appStatuses, lastScriptRun, managedComputers, scriptsForDevice, updateStatus, type AppStatus } from "@/lab/endpoints";
import type { ComputerObject, DeviceScript, ManagedApp, ScriptRunRecord, World } from "@/lab/types";
import { APP_STATE_TONE, INTUNE, SCHEDULE_LABEL, SCRIPT_STATUS_TONE, targetChoices, targetName, UPDATE_TONE } from "@/lib/endpoints-ui";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDate, formatDateTime } from "@/lib/lab-format";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

function ListButton({ current, onClick, title, detail, badge }: { current: boolean; onClick: () => void; title: string; detail: string; badge?: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-current={current ? "true" : undefined}
      onClick={onClick}
      className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", current ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block text-xs">{detail}</span>
      </span>
      {badge}
    </button>
  );
}

// ------------------------------------------------------------------- apps
export function AppsTab({ world, selectedId, onSelect, onOpenDevice }: { world: World; selectedId: string | null; onSelect: (id: string) => void; onOpenDevice: (id: string) => void }) {
  const id = useId();
  const apps = world.endpoints.apps;
  const selected = apps.find((a) => a.id === selectedId) ?? apps[0];
  const states = useMemo(() => {
    const all = new Map<string, { c: ComputerObject; s: AppStatus }[]>();
    for (const c of managedComputers(world)) for (const s of appStatuses(world, c)) all.set(s.app.id, [...(all.get(s.app.id) ?? []), { c, s }]);
    return all;
  }, [world]);
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-2 lg:w-80 lg:shrink-0">
        <h2 id={`${id}-list`} className="text-sm font-semibold">
          Apps
        </h2>
        <ul className="space-y-px">
          {apps.map((a) => {
            const failed = (states.get(a.id) ?? []).filter((x) => x.s.state === "Failed").length;
            return (
              <li key={a.id}>
                <ListButton current={a.id === selected?.id} onClick={() => onSelect(a.id)} title={a.name} detail={`${a.type} · ${a.version}`} badge={failed > 0 ? <StatusBadge tone="danger">{failed} failed</StatusBadge> : undefined} />
              </li>
            );
          })}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">{selected && <AppDetail key={selected.id} world={world} app={selected} states={states.get(selected.id) ?? []} onOpenDevice={onOpenDevice} />}</div>
    </div>
  );
}

function AppDetail({ world, app, states, onOpenDevice }: { world: World; app: ManagedApp; states: { c: ComputerObject; s: AppStatus }[]; onOpenDevice: (id: string) => void }) {
  const id = useId();
  const choices = targetChoices(world);
  const [target, setTarget] = useState(choices[0]?.id ?? "");
  const [intent, setIntent] = useState<"required" | "available" | "exclude">("required");
  const dep = app.dependsOn ? world.endpoints.apps.find((a) => a.id === app.dependsOn) : undefined;
  const counts = new Map<string, number>();
  for (const x of states) counts.set(x.s.state, (counts.get(x.s.state) ?? 0) + 1);
  const failed = states.filter((x) => x.s.state === "Failed");
  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {app.name}
          </h2>
          {[...counts.entries()].map(([s, n]) => (
            <StatusBadge key={s} tone={APP_STATE_TONE[s as AppStatus["state"]]}>
              {s}: {n}
            </StatusBadge>
          ))}
        </div>
        <Facts
          rows={[
            ["Publisher and version", `${app.publisher}, ${app.version}`],
            ["Type", app.type],
            ["Size", `${app.sizeGb} GB (installs need about ${(app.sizeGb + 1).toFixed(1)} GB free)`],
            ["Last changed", formatDateTime(app.modified)],
          ]}
        />
      </div>
      {dep && (
        <Section title="Dependency">
          <p className="text-sm">
            Needs <span className="font-medium">{dep.name}</span> installed first.
          </p>
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-auto`}
              checked={Boolean(app.autoInstallDependency)}
              onCheckedChange={(v) => labAction(() => engine.endpoints.setAutoInstallDependency(app.id, v === true, INTUNE), { message: `${app.name}: automatic dependency install ${v === true ? "on" : "off"}` })}
            />
            <Label htmlFor={`${id}-auto`} className="font-normal">
              Automatically install the dependency (even where it isn't assigned)
            </Label>
          </div>
        </Section>
      )}
      <Section title="Assignments">
        <ul className="divide-y rounded-md border text-sm">
          {app.assignments
            .filter((a) => !a.removedAt)
            .map((a) => (
              <li key={`${a.groupId}-${a.intent}`} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <StatusBadge tone={a.intent === "exclude" ? "warning" : a.intent === "required" ? "info" : "neutral"}>{a.intent === "required" ? "Required" : a.intent === "available" ? "Available" : "Excluded"}</StatusBadge>
                <span className="mr-auto">{targetName(world, a.groupId)}</span>
                <Button size="sm" variant="ghost" onClick={() => labAction(() => engine.endpoints.setAppAssignment(app.id, a.groupId, null, INTUNE), { message: `Removed ${targetName(world, a.groupId)} from ${app.name}`, command: "Update-MgDeviceAppManagementMobileAppAssignment" })}>
                  Remove<span className="sr-only"> {targetName(world, a.groupId)}</span>
                </Button>
              </li>
            ))}
        </ul>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-g`}>Group</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger id={`${id}-g`} className="w-64 max-w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {choices.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-i`}>Assignment</Label>
            <Select value={intent} onValueChange={(v) => setIntent(v as typeof intent)}>
              <SelectTrigger id={`${id}-i`} className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="required">Required</SelectItem>
                <SelectItem value="available">Available</SelectItem>
                <SelectItem value="exclude">Excluded</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" variant="outline" disabled={!target} onClick={() => labAction(() => engine.endpoints.setAppAssignment(app.id, target, intent, INTUNE), { message: `${app.name}: ${intent} for ${targetName(world, target)}`, command: "Update-MgDeviceAppManagementMobileAppAssignment" })}>
            Assign
          </Button>
        </div>
      </Section>
      <Section title={`Install failures (${failed.length})`}>
        <Table aria-label="Devices where the install failed" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Device</TableHead>
              <TableHead>Error</TableHead>
              <TableHead>Last attempt</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {failed.map(({ c, s }) => (
              <TableRow key={c.id}>
                <TableCell>
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenDevice(c.id)}>
                    {c.cn}
                  </Button>
                </TableCell>
                <TableCell className="text-xs whitespace-normal">
                  <span className="ns-mono">{s.error}</span> {s.detail}
                </TableCell>
                <TableCell className="text-xs">{formatDateTime(s.at)}</TableCell>
              </TableRow>
            ))}
            {failed.length === 0 && (
              <TableRow>
                <TableCell colSpan={3}>No failed installs.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <p className="text-xs">Intune retries a failed required install about 24 hours later, when the app changes, or when you sync the device.</p>
      </Section>
    </article>
  );
}

// ---------------------------------------------------------------- scripts
export function ScriptsTab({ world, selectedId, onSelect, onOpenDevice }: { world: World; selectedId: string | null; onSelect: (id: string) => void; onOpenDevice: (id: string) => void }) {
  const id = useId();
  const [creating, setCreating] = useState(false);
  const scripts = world.endpoints.scripts;
  const selected = scripts.find((s) => s.id === selectedId) ?? scripts[0];
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-2 lg:w-80 lg:shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-list`} className="mr-auto text-sm font-semibold">
            Scripts and remediations
          </h2>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            New script
          </Button>
        </div>
        <ul className="space-y-px">
          {scripts.map((s) => (
            <li key={s.id}>
              <ListButton current={s.id === selected?.id} onClick={() => onSelect(s.id)} title={s.name} detail={`${s.kind === "remediation" ? "Remediation" : "Platform script"} · ${s.assignments.some((a) => !a.removedAt) ? SCHEDULE_LABEL[s.schedule] : "On demand"}`} />
            </li>
          ))}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">{selected && <ScriptDetail key={`${selected.id}-${selected.version}-${selected.modified}`} world={world} script={selected} onOpenDevice={onOpenDevice} />}</div>
      <ScriptDialog open={creating} onOpenChange={setCreating} onSaved={onSelect} />
    </div>
  );
}

function ScriptDetail({ world, script, onOpenDevice }: { world: World; script: DeviceScript; onOpenDevice: (id: string) => void }) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const choices = targetChoices(world);
  const [target, setTarget] = useState(choices[0]?.id ?? "");
  const live = script.assignments.filter((a) => !a.removedAt).map((a) => a.groupId);
  const runs = useMemo(
    () =>
      managedComputers(world)
        .map((c) => ({ c, run: lastScriptRun(world, c, script), assigned: scriptsForDevice(world, c).includes(script) }))
        .filter((x) => x.run || x.assigned),
    [world, script],
  );
  const counts = new Map<string, number>();
  for (const r of runs) {
    const k = r.run ? r.run.status : "Pending";
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const problems = runs.filter((r) => r.run && SCRIPT_STATUS_TONE[r.run.status] !== "success").slice(0, 25);
  const assign = (ids: string[], message: string) => labAction(() => engine.endpoints.setScriptAssignments(script.id, ids, INTUNE), { message, command: "Set-MgBetaDeviceManagementDeviceHealthScriptAssignment" });
  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {script.name}
          </h2>
          {[...counts.entries()].map(([s, n]) => (
            <StatusBadge key={s} tone={s === "Pending" ? "neutral" : SCRIPT_STATUS_TONE[s as ScriptRunRecord["status"]]}>
              {s === "Pending" ? "Not run yet" : SCRIPT_STATUS_LABEL[s as ScriptRunRecord["status"]]}: {n}
            </StatusBadge>
          ))}
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </div>
        <p className="text-sm">{script.description}</p>
        <p className="text-xs">
          {script.kind === "remediation" ? "Remediation" : "Platform script"} · version {script.version} · {SCHEDULE_LABEL[script.schedule]} when assigned · by <span className="ns-mono">{script.author}</span> · changed {formatDateTime(script.modified)}
        </p>
      </div>
      {script.detection && (
        <Section title="Detection script (exit 1 = issue found)">
          <pre className="ns-mono overflow-x-auto rounded-md border bg-muted/40 p-2 text-xs">{script.detection}</pre>
        </Section>
      )}
      <Section title={script.kind === "remediation" ? "Remediation script" : "Script"}>
        <pre className="ns-mono overflow-x-auto rounded-md border bg-muted/40 p-2 text-xs">{script.script}</pre>
      </Section>
      <Section title="Assignments">
        <ul className="divide-y rounded-md border text-sm">
          {live.map((g) => (
            <li key={g} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              <span className="mr-auto">{targetName(world, g)}</span>
              <Button size="sm" variant="ghost" onClick={() => assign(live.filter((x) => x !== g), `Removed ${targetName(world, g)} from '${script.name}'`)}>
                Remove<span className="sr-only"> {targetName(world, g)}</span>
              </Button>
            </li>
          ))}
          {live.length === 0 && <li className="px-3 py-1.5">Not assigned: runs only when you start it on a device.</li>}
        </ul>
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-g`}>Group</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger id={`${id}-g`} className="w-64 max-w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {choices.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" variant="outline" disabled={!target || live.includes(target)} onClick={() => assign([...live, target], `Assigned '${script.name}' to ${targetName(world, target)}`)}>
            Assign
          </Button>
        </div>
      </Section>
      <Section title="Problems on devices">
        <Table aria-label="Devices where the script didn't succeed" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Device</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Output</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {problems.map(({ c, run }) => (
              <TableRow key={c.id}>
                <TableCell className="align-top">
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenDevice(c.id)}>
                    {c.cn}
                  </Button>
                </TableCell>
                <TableCell className="align-top">
                  {run && <StatusBadge tone={SCRIPT_STATUS_TONE[run.status]}>{SCRIPT_STATUS_LABEL[run.status]}</StatusBadge>}
                  <span className="block text-xs">{formatDateTime(run?.at)}</span>
                </TableCell>
                <TableCell className="align-top whitespace-normal">
                  <pre className="ns-mono text-xs whitespace-pre-wrap">{[run?.detectionOutput, run?.output].filter(Boolean).join("\n")}</pre>
                </TableCell>
              </TableRow>
            ))}
            {problems.length === 0 && (
              <TableRow>
                <TableCell colSpan={3}>No failures.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Section>
      <ScriptDialog open={editing} onOpenChange={setEditing} script={script} onSaved={() => undefined} />
    </article>
  );
}

function ScriptDialog({ open, onOpenChange, script, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; script?: DeviceScript; onSaved: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState(script?.name ?? "");
  const [description, setDescription] = useState(script?.description ?? "");
  const [kind, setKind] = useState<DeviceScript["kind"]>(script?.kind ?? "remediation");
  const [detection, setDetection] = useState(script?.detection ?? "$s = Get-Service -Name Spooler\nif ($s.Status -ne 'Running') { exit 1 }\nexit 0");
  const [body, setBody] = useState(script?.script ?? "Start-Service -Name Spooler");
  const [schedule, setSchedule] = useState<DeviceScript["schedule"]>(script?.schedule ?? "daily");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let saved = "";
    const err = formAction(
      () => {
        const r = engine.endpoints.saveScript({ id: script?.id, name, description, kind, script: body, detection: kind === "remediation" ? detection : undefined, schedule }, INTUNE);
        if ("id" in r) saved = r.id;
      },
      { message: script ? `Saved '${name}'` : `Created '${name}'` },
    );
    setError(err);
    if (!err) {
      onOpenChange(false);
      if (saved) onSaved(saved);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>{script ? `Edit '${script.name}'` : "New script or remediation"}</DialogTitle>
            <DialogDescription>Scripts run as SYSTEM on each device in scope, through the lab's PowerShell. They can change only the device they run on.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-n`}>Name</Label>
              <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} required />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-k`}>Kind</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as DeviceScript["kind"])} disabled={Boolean(script)}>
                <SelectTrigger id={`${id}-k`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="remediation">Remediation (detection + fix)</SelectItem>
                  <SelectItem value="platform">Platform script</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-d`}>Description</Label>
              <Input id={`${id}-d`} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-s`}>Schedule when assigned</Label>
              <Select value={schedule} onValueChange={(v) => setSchedule(v as DeviceScript["schedule"])}>
                <SelectTrigger id={`${id}-s`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="once">Once</SelectItem>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="hourly">Hourly</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {kind === "remediation" && (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-det`}>Detection script (exit 1 when the issue is found)</Label>
              <Textarea id={`${id}-det`} value={detection} onChange={(e) => setDetection(e.target.value)} rows={5} className="ns-mono text-xs" spellCheck={false} />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-b`}>{kind === "remediation" ? "Remediation script" : "Script"}</Label>
            <Textarea id={`${id}-b`} value={body} onChange={(e) => setBody(e.target.value)} rows={6} className="ns-mono text-xs" spellCheck={false} />
          </div>
          {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">{script ? "Save" : "Create"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- updates
export function UpdatesTab({ world, onOpenDevice }: { world: World; onOpenDevice: (id: string) => void }) {
  const now = engine.now();
  const rows = useMemo(() => managedComputers(world).map((c) => ({ c, u: updateStatus(world, c, now) })), [world, now]);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.u.state, (counts.get(r.u.state) ?? 0) + 1);
  const attention = rows.filter((r) => r.u.state === "Restart required" || r.u.state === "End of servicing").slice(0, 40);
  const ring = world.endpoints.updateRing;
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,26rem)_1fr]">
      <div className="space-y-4">
        <Section title={ring.name}>
          <Facts
            rows={[
              ["Quality update deferral", `${ring.qualityDeferralDays} days after release`],
              ["Restart deadline", `${ring.deadlineDays} days after install`],
              ["Assigned to", "All devices"],
            ]}
          />
        </Section>
        <Section title="Latest cumulative updates">
          <ul className="divide-y rounded-md border text-sm">
            {world.endpoints.updates.map((u) => (
              <li key={u.kb} className="px-3 py-1.5">
                <span className="font-medium">{u.kb}</span> for Windows 11 build {u.release}: 10.0.{u.build}, released {formatDate(u.releasedAt)}
              </li>
            ))}
            <li className="px-3 py-1.5 text-xs">Windows 11 23H2 (22631) Enterprise reached the end of servicing on 10 November 2026 and gets no more updates.</li>
          </ul>
        </Section>
      </div>
      <Section title="Devices">
        <div className="flex flex-wrap gap-2">
          {[...counts.entries()].map(([s, n]) => (
            <StatusBadge key={s} tone={UPDATE_TONE[s as keyof typeof UPDATE_TONE]}>
              {s}: {n}
            </StatusBadge>
          ))}
        </div>
        <Table aria-label="Devices that need attention" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Device</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {attention.map(({ c, u }) => (
              <TableRow key={c.id}>
                <TableCell>
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenDevice(c.id)}>
                    {c.cn}
                  </Button>
                </TableCell>
                <TableCell>
                  <StatusBadge tone={UPDATE_TONE[u.state]}>{u.state}</StatusBadge>
                </TableCell>
                <TableCell className="text-xs whitespace-normal">{u.detail}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-xs">Showing up to 40 devices that need a restart or a feature update.</p>
      </Section>
    </div>
  );
}
