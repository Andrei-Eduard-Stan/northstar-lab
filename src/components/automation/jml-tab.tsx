import { useId, useMemo, useState, type FormEvent } from "react";
import { PlayIcon, PlusIcon, SearchCheckIcon } from "lucide-react";
import { toast } from "sonner";
import { Facts, Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/hooks/use-confirm";
import { checkJml, departmentOu, devicesOf, eventSubject, nextEmployeeId, planJml, roleGroupSam } from "@/lab/jml";
import { DEPARTMENTS, OFFICES } from "@/lab/names";
import type { HrEvent, HrJoiner, JmlRun, JmlStep, UserObject, World } from "@/lab/types";
import { HR_STATUS_TONE, JML, KIND_LABEL, STEP_TONE } from "@/lib/automation-ui";
import { errorText, formAction } from "@/lib/lab-actions";
import { formatDate, formatDateTime } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

const STATUS_ORDER: Record<HrEvent["status"], number> = { "Needs attention": 0, Pending: 1, Completed: 2 };

function userLabel(u: UserObject | undefined): string {
  return u ? `${u.displayName ?? u.cn} (${u.sam})` : "unknown";
}

export function JmlTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string) => void }) {
  const id = useId();
  const [creating, setCreating] = useState(false);
  const events = useMemo(() => [...world.automation.hrEvents].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.id.localeCompare(a.id)), [world]);
  const selected = events.find((e) => e.id === selectedId) ?? events[0];
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-2 lg:w-80 lg:shrink-0">
        <div className="flex items-center gap-2">
          <h2 id={`${id}-list`} className="mr-auto text-sm font-semibold">
            HR events
          </h2>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden="true" /> Simulate HR event
          </Button>
        </div>
        {events.length === 0 ? (
          <p className="text-sm">No HR events. Simulate one from the HR system.</p>
        ) : (
          <ul className="space-y-px">
            {events.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  aria-current={e.id === selected?.id ? "true" : undefined}
                  onClick={() => onSelect(e.id)}
                  className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", e.id === selected?.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">
                      {e.id} · {KIND_LABEL[e.kind]}
                    </span>
                    <span className="block text-xs">
                      {eventSubject(world, e)} · effective {formatDate(e.effective)}
                    </span>
                  </span>
                  <StatusBadge tone={HR_STATUS_TONE[e.status]}>{e.status}</StatusBadge>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs">HR events arrive from the HR system. The assistant runs each step as your persona, so your rights apply step by step.</p>
      </aside>
      <div className="min-w-0 flex-1">{selected && <HrEventDetail key={selected.id} world={world} event={selected} onPin={() => onSelect(selected.id)} />}</div>
      <HrEventDialog open={creating} onOpenChange={setCreating} world={world} onCreated={onSelect} />
    </div>
  );
}

function StepList({ steps, label }: { steps: JmlStep[]; label: string }) {
  return (
    <ol aria-label={label} className="divide-y rounded-md border text-sm">
      {steps.map((s, i) => (
        <li key={`${s.key}-${i}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
          <span className="w-6 shrink-0 tabular-nums">{i + 1}.</span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{s.action}</span>
            <span className="block text-xs">
              {s.system} · {s.detail}
            </span>
            {s.message && <span className="block text-xs">{s.message}</span>}
          </span>
          <StatusBadge tone={STEP_TONE[s.status]}>{s.status}</StatusBadge>
        </li>
      ))}
    </ol>
  );
}

function HrEventDetail({ world, event, onPin }: { world: World; event: HrEvent; onPin: () => void }) {
  const id = useId();
  const confirm = useConfirm();
  const [preview, setPreview] = useState<JmlRun | null>(null);
  const subject = eventSubject(world, event);
  const user = event.userId ? world.users[event.userId] : event.resultUserId ? world.users[event.resultUserId] : undefined;
  const checks = checkJml(world, event);
  const plan = planJml(world, event);
  const command = `Invoke-LabJml -Id ${event.id}`;

  const execute = async (whatIf: boolean) => {
    if (!whatIf) {
      const ok = await confirm({
        title: `Run ${event.id} for ${subject}?`,
        description: `The assistant makes ${plan.length} changes as your persona. ${event.kind === "leaver" ? "The account is disabled and its access removed." : "Check the preview first if you haven't."}`,
        confirmLabel: "Run",
        destructive: event.kind === "leaver",
      });
      if (!ok) return;
    }
    // Keep this event selected: the list re-sorts when its status changes.
    onPin();
    let run: JmlRun;
    try {
      run = engine.runJml(event.id, { whatIf }, JML);
    } catch (error) {
      toast.error(errorText(error));
      return;
    }
    const failed = run.steps.filter((s) => s.status === "Failed" || s.status === "Would fail").length;
    if (whatIf) {
      setPreview(run);
      const message = failed ? `Preview: ${failed} of ${run.steps.length} steps would fail` : `Preview: all ${run.steps.length} steps would run`;
      if (failed) toast.warning(message, { description: `PowerShell: ${command} -WhatIf` });
      else toast.success(message, { description: `PowerShell: ${command} -WhatIf` });
      useUiStore.getState().announce(message);
      return;
    }
    setPreview(null);
    const message = `${event.id}: ${run.outcome === "Completed" ? "completed" : `needs attention (${failed} failed)`}`;
    if (failed) toast.warning(message, { description: `PowerShell: ${command}` });
    else toast.success(message, { description: `PowerShell: ${command}` });
    useUiStore.getState().announce(message);
  };

  const facts: [string, React.ReactNode][] = [
    ["Received from HR", formatDateTime(event.received)],
    ["Effective", formatDateTime(event.effective)],
  ];
  if (event.kind === "joiner" && event.joiner) {
    const j = event.joiner;
    const manager = j.managerId ? world.users[j.managerId] : undefined;
    facts.push(["Role", `${j.title}, ${j.department}`], ["Office", j.office], ["Worker type", j.workerType], ["Manager", manager ? userLabel(manager) : "None"], ["Employee ID", j.employeeId]);
    if (event.resultUserId) facts.push(["Account", userLabel(world.users[event.resultUserId])]);
  } else {
    facts.push(["Account", userLabel(user)]);
    if (user) facts.push(["Current role", `${user.title ?? "(no title)"}, ${user.department ?? "(no department)"}`]);
    if (event.kind === "mover" && event.move) facts.push(["New role", `${event.move.title}, ${event.move.department} (role group ${roleGroupSam(event.move.department)})`]);
    if (event.kind === "leaver" && user) {
      const devices = devicesOf(world, user.id);
      facts.push(["Devices", devices.length ? devices.map((c) => c.cn).join(", ") : "None"]);
    }
  }
  if (event.note) facts.push(["HR note", event.note]);

  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {event.id} · {KIND_LABEL[event.kind]}: {subject}
          </h2>
          <StatusBadge tone={HR_STATUS_TONE[event.status]}>{event.status}</StatusBadge>
        </div>
        <Facts rows={facts} />
      </div>
      <Section
        title={preview ? `Preview (${formatDateTime(preview.at)})` : "Plan"}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void execute(true)}>
              <SearchCheckIcon aria-hidden="true" /> Preview with -WhatIf
            </Button>
            <Button size="sm" onClick={() => void execute(false)} disabled={event.status === "Completed"}>
              <PlayIcon aria-hidden="true" /> {event.status === "Needs attention" ? "Run again" : "Run"}
            </Button>
          </div>
        }
      >
        <p className="text-sm">
          {preview
            ? "Each step was checked against your rights without changing anything. Steps that depend on the new account can't be checked until it exists."
            : `What the assistant does for this ${KIND_LABEL[event.kind].toLowerCase()}. PowerShell: `}
          {!preview && <code className="ns-mono">{command} -WhatIf</code>}
        </p>
        <StepList steps={preview ? preview.steps : plan} label={preview ? "Preview results" : "Planned steps"} />
      </Section>
      <Section title="Checks">
        <ul className="divide-y rounded-md border text-sm">
          {checks.map((c) => (
            <li key={c.label} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <StatusBadge tone={c.passed ? "success" : "warning"}>{c.passed ? "Passed" : "Not yet"}</StatusBadge>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{c.label}</span>
                <span className="block text-xs">{c.detail}</span>
              </span>
            </li>
          ))}
        </ul>
        <p className="text-xs">Checks read the directory, Entra ID and Intune as they are now, so changes made by hand count too.</p>
      </Section>
      <Section title="Runs">
        {event.runs.length === 0 ? (
          <p className="text-sm">Not run yet.</p>
        ) : (
          <ul className="space-y-2">
            {event.runs.map((r) => (
              <li key={r.at}>
                <details className="rounded-md border">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="mr-auto">
                      {formatDateTime(r.at)} by {r.by} ({r.persona})
                    </span>
                    <StatusBadge tone={r.outcome === "Completed" ? "success" : "warning"}>{r.outcome}</StatusBadge>
                  </summary>
                  <div className="p-2">
                    <StepList steps={r.steps} label={`Steps run at ${formatDateTime(r.at)}`} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </article>
  );
}

const DEPARTMENT_NAMES = DEPARTMENTS.map((d) => d.name);

function HrEventDialog({ open, onOpenChange, world, onCreated }: { open: boolean; onOpenChange: (v: boolean) => void; world: World; onCreated: (id: string) => void }) {
  const id = useId();
  const today = new Date(engine.now()).toISOString().slice(0, 10);
  const departments = DEPARTMENT_NAMES.filter((d) => departmentOu(world, d));
  const [kind, setKind] = useState<HrEvent["kind"]>("joiner");
  const [givenName, setGivenName] = useState("");
  const [surname, setSurname] = useState("");
  const [department, setDepartment] = useState(departments[0] ?? "");
  const [title, setTitle] = useState("");
  const [office, setOffice] = useState<string>(OFFICES[0].name);
  const [workerType, setWorkerType] = useState<HrJoiner["workerType"]>("Permanent");
  const [account, setAccount] = useState("");
  const [manager, setManager] = useState("");
  const [effective, setEffective] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const people = useMemo(() => Object.values(world.users).filter((u) => u.department && u.enabled).sort((a, b) => a.sam.localeCompare(b.sam)), [world]);
  const titles = useMemo(() => {
    const spec = DEPARTMENTS.find((d) => d.name === department);
    return spec ? [...new Set(spec.teams.flatMap((t) => [...t.titles, t.lead]))] : [];
  }, [department]);
  const findUser = (text: string) => {
    const sam = text.trim().replace(/^.*\(([^)]+)\)$/, "$1").toLowerCase();
    return people.find((u) => u.sam.toLowerCase() === sam);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let created = "";
    const err = formAction(
      () => {
        const mgr = manager.trim() ? findUser(manager) : undefined;
        if (manager.trim() && !mgr) throw new Error(`No enabled account '${manager.trim()}'. Pick a manager from the list.`);
        const effectiveIso = new Date(`${effective}T09:00:00`).toISOString();
        if (Number.isNaN(Date.parse(effectiveIso))) throw new Error("Enter the effective date.");
        let e: HrEvent;
        if (kind === "joiner") {
          if (!givenName.trim() || !surname.trim() || !title.trim()) throw new Error("A joiner needs a first name, a surname and a job title.");
          e = engine.addHrEvent({ kind, effective: effectiveIso, note: note.trim() || undefined, joiner: { givenName: givenName.trim(), surname: surname.trim(), department, title: title.trim(), office, managerId: mgr?.id ?? null, workerType, employeeId: nextEmployeeId(world) } });
        } else {
          const u = findUser(account);
          if (!u) throw new Error(`No enabled account '${account.trim()}'. Pick the employee from the list.`);
          if (kind === "mover") {
            if (!title.trim()) throw new Error("A mover needs the new job title.");
            if (department === u.department && title.trim() === u.title) throw new Error(`${u.displayName ?? u.sam} already has that role.`);
            e = engine.addHrEvent({ kind, effective: effectiveIso, userId: u.id, note: note.trim() || undefined, move: { department, title: title.trim(), managerId: mgr?.id ?? null } });
          } else {
            e = engine.addHrEvent({ kind, effective: effectiveIso, userId: u.id, note: note.trim() || undefined });
          }
        }
        created = e.id;
      },
      { message: `HR event received (${KIND_LABEL[kind].toLowerCase()})` },
    );
    setError(err);
    if (!err) {
      onOpenChange(false);
      setGivenName("");
      setSurname("");
      setTitle("");
      setAccount("");
      setManager("");
      setNote("");
      if (created) onCreated(created);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Simulate an HR event</DialogTitle>
            <DialogDescription>Stands in for the HR system's feed. Nothing changes until someone runs the event in the JML assistant.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-k`}>Event</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as HrEvent["kind"])}>
                <SelectTrigger id={`${id}-k`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="joiner">Joiner (new starter)</SelectItem>
                  <SelectItem value="mover">Mover (role change)</SelectItem>
                  <SelectItem value="leaver">Leaver</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-eff`}>Effective date</Label>
              <Input id={`${id}-eff`} type="date" value={effective} onChange={(e) => setEffective(e.target.value)} required />
            </div>
            {kind === "joiner" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-gn`}>First name</Label>
                  <Input id={`${id}-gn`} value={givenName} onChange={(e) => setGivenName(e.target.value)} autoComplete="off" required />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-sn`}>Surname</Label>
                  <Input id={`${id}-sn`} value={surname} onChange={(e) => setSurname(e.target.value)} autoComplete="off" required />
                </div>
              </>
            ) : (
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-acc`}>Employee</Label>
                <Input id={`${id}-acc`} value={account} onChange={(e) => setAccount(e.target.value)} list={`${id}-people`} placeholder="Type a name or sign-in name" autoComplete="off" required />
              </div>
            )}
            {kind !== "leaver" && (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-dep`}>{kind === "mover" ? "New department" : "Department"}</Label>
                  <Select value={department} onValueChange={setDepartment}>
                    <SelectTrigger id={`${id}-dep`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {departments.map((d) => (
                        <SelectItem key={d} value={d}>
                          {d}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-ti`}>{kind === "mover" ? "New job title" : "Job title"}</Label>
                  <Input id={`${id}-ti`} value={title} onChange={(e) => setTitle(e.target.value)} list={`${id}-titles`} autoComplete="off" required />
                  <datalist id={`${id}-titles`}>
                    {titles.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-mgr`}>Manager (optional)</Label>
                  <Input id={`${id}-mgr`} value={manager} onChange={(e) => setManager(e.target.value)} list={`${id}-people`} autoComplete="off" />
                </div>
              </>
            )}
            {kind === "joiner" && (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-of`}>Office</Label>
                  <Select value={office} onValueChange={setOffice}>
                    <SelectTrigger id={`${id}-of`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      {OFFICES.map((o) => (
                        <SelectItem key={o.name} value={o.name}>
                          {o.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-wt`}>Worker type</Label>
                  <Select value={workerType} onValueChange={(v) => setWorkerType(v as HrJoiner["workerType"])}>
                    <SelectTrigger id={`${id}-wt`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper">
                      <SelectItem value="Permanent">Permanent</SelectItem>
                      <SelectItem value="Fixed-term contractor">Fixed-term contractor</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-note`}>HR note (optional)</Label>
              <Input id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <datalist id={`${id}-people`}>
            {people.map((u) => (
              <option key={u.id} value={`${u.displayName ?? u.cn} (${u.sam})`} />
            ))}
          </datalist>
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Send to the JML assistant</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
