import { useId, useState, type FormEvent } from "react";
import { FileCodeIcon, PencilIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Facts, Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/hooks/use-confirm";
import { personaAccount, personaById, type PersonaId } from "@/lab/permissions";
import { TASK_RESULT_TEXT, triggerText } from "@/lab/tasks";
import type { ScheduledTask, TaskTrigger, World } from "@/lab/types";
import { TASKS } from "@/lib/automation-ui";
import { errorText, formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime, psQuote } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { engine, useWorkspaceVersion, workspace } from "@/state/lab";

function lastResult(t: ScheduledTask): { text: string; tone: "success" | "danger" | "neutral" } {
  const last = t.history[0];
  if (!last) return { text: "Not run yet", tone: "neutral" };
  return last.exitCode === 0 ? { text: "Last run OK", tone: "success" } : { text: `Last run 0x${last.exitCode.toString(16)}`, tone: "danger" };
}

function isRunnable(name: string): boolean {
  return /\.(ps1|py)$/i.test(name);
}

export function TasksTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const id = useId();
  const [creating, setCreating] = useState(false);
  const tasks = world.automation.tasks;
  const selected = tasks.find((t) => t.id === selectedId) ?? tasks[0];
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-2 lg:w-80 lg:shrink-0">
        <div className="flex items-center gap-2">
          <h2 id={`${id}-list`} className="mr-auto text-sm font-semibold">
            Task Scheduler on NS-ADM01
          </h2>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden="true" /> New task
          </Button>
        </div>
        {tasks.length === 0 ? (
          <p className="text-sm">No tasks. Create one to run a C:\Lab script on a schedule.</p>
        ) : (
          <ul className="space-y-px">
            {tasks.map((t) => {
              const r = lastResult(t);
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-current={t.id === selected?.id ? "true" : undefined}
                    onClick={() => onSelect(t.id)}
                    className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", t.id === selected?.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{t.name}</span>
                      <span className="block text-xs">{t.enabled ? triggerText(t.trigger) : "Disabled"}</span>
                    </span>
                    <StatusBadge tone={r.tone}>{r.text}</StatusBadge>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs">Tasks run on lab time as the account that registered them, with that account's rights.</p>
      </aside>
      <div className="min-w-0 flex-1">{selected && <TaskDetail key={selected.id} world={world} task={selected} onDeleted={() => onSelect(null)} />}</div>
      <TaskDialog open={creating} onOpenChange={setCreating} onSaved={onSelect} />
    </div>
  );
}

function TaskDetail({ world, task, onDeleted }: { world: World; task: ScheduledTask; onDeleted: () => void }) {
  const id = useId();
  const confirm = useConfirm();
  useWorkspaceVersion();
  const [editing, setEditing] = useState(false);
  const account = personaAccount(world, task.runAs as PersonaId);
  const persona = personaById(task.runAs as PersonaId);
  const scriptFile = workspace.exists(task.script);
  const r = lastResult(task);
  const action = `${/\.py$/i.test(task.script) ? "python.exe" : "pwsh.exe -NoProfile -File"} C:\\Lab\\${task.script}${task.arguments ? ` ${task.arguments}` : ""}`;

  const runNow = () => {
    try {
      const run = engine.runTask(task.id, "Manual");
      const message = `${task.name}: ${run.exitCode === 0 ? "completed" : `failed (0x${run.exitCode.toString(16)})`}`;
      if (run.exitCode === 0) toast.success(message, { description: `PowerShell: Start-ScheduledTask -TaskName ${psQuote(task.name)}` });
      else toast.error(message, { description: run.errors[0] });
      useUiStore.getState().announce(message);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const remove = async () => {
    const ok = await confirm({ title: `Delete '${task.name}'?`, description: "The task and its run history are removed. The script stays in C:\\Lab.", confirmLabel: "Delete", destructive: true });
    if (!ok) return;
    if (labAction(() => engine.unregisterTask(task.id, TASKS), { message: `Deleted '${task.name}'`, command: `Unregister-ScheduledTask -TaskName ${psQuote(task.name)}` })) onDeleted();
  };

  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {task.name}
          </h2>
          <StatusBadge tone={task.enabled ? "info" : "neutral"}>{task.enabled ? "Ready" : "Disabled"}</StatusBadge>
          <StatusBadge tone={r.tone}>{r.text}</StatusBadge>
        </div>
        {task.description && <p className="text-sm">{task.description}</p>}
        <Facts
          rows={[
            ["Action", <code className="ns-mono break-all text-xs">{action}</code>],
            ["Trigger", triggerText(task.trigger)],
            ["Runs as", `${world.domain.netbios}\\${account?.sam ?? task.author} (${persona?.label ?? task.runAs})`],
            ["Author", `${task.author}, ${formatDateTime(task.created)}`],
            ["Next run", task.enabled ? formatDateTime(task.nextRunAt, "Not scheduled") : "Disabled"],
            ["Last run result", task.history[0] ? `${formatDateTime(task.history[0].at)}: ${TASK_RESULT_TEXT(task.history[0].exitCode)}` : TASK_RESULT_TEXT(267011)],
          ]}
        />
        {!scriptFile && (
          <p role="status" className="rounded-md border border-amber-700/40 bg-amber-50 p-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
            C:\Lab\{task.script} doesn't exist, so the task will fail until you create it.
          </p>
        )}
        {account && !account.enabled && (
          <p role="status" className="rounded-md border border-amber-700/40 bg-amber-50 p-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
            The task's account ({account.sam}) is disabled: runs fail with a logon failure.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={runNow}>
            <PlayIcon aria-hidden="true" /> Run now
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              labAction(() => engine.updateTask(task.id, { enabled: !task.enabled }, TASKS), {
                message: `'${task.name}' ${task.enabled ? "disabled" : "enabled"}`,
                command: `${task.enabled ? "Disable" : "Enable"}-ScheduledTask -TaskName ${psQuote(task.name)}`,
              })
            }
          >
            {task.enabled ? "Disable" : "Enable"}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <PencilIcon aria-hidden="true" /> Edit
          </Button>
          {scriptFile && (
            <Button size="sm" variant="outline" asChild>
              <Link to={`/terminal?file=${encodeURIComponent(task.script)}`}>
                <FileCodeIcon aria-hidden="true" /> Open {task.script}
              </Link>
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void remove()}>
            <Trash2Icon aria-hidden="true" /> Delete
          </Button>
        </div>
      </div>
      <Section title="History">
        {task.history.length === 0 ? (
          <p className="text-sm">No runs yet.</p>
        ) : (
          <ul className="space-y-2">
            {task.history.map((run, i) => (
              <li key={`${run.at}-${i}`}>
                <details className="rounded-md border" open={i === 0}>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-sm">
                    <span className="mr-auto">
                      {formatDateTime(run.at)} · {run.trigger === "Manual" ? "Run now" : "On schedule"} · {run.durationMs} ms
                    </span>
                    <StatusBadge tone={run.exitCode === 0 ? "success" : "danger"}>{run.exitCode === 0 ? "0x0" : `0x${run.exitCode.toString(16)}`}</StatusBadge>
                  </summary>
                  <div className="space-y-2 p-3">
                    {run.errors.length > 0 && (
                      <ul aria-label="Errors" className="space-y-1 text-sm text-destructive">
                        {run.errors.map((e, j) => (
                          <li key={j}>{e}</li>
                        ))}
                      </ul>
                    )}
                    <pre className="ns-mono max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2 text-xs">{run.output.trim() || "(no output)"}</pre>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <TaskDialog open={editing} onOpenChange={setEditing} task={task} onSaved={() => undefined} />
    </article>
  );
}

function TaskDialog({ open, onOpenChange, task, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; task?: ScheduledTask; onSaved: (id: string) => void }) {
  const id = useId();
  useWorkspaceVersion();
  const scripts = workspace.list().filter((f) => isRunnable(f.name)).map((f) => f.name);
  const [name, setName] = useState(task?.name ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [script, setScript] = useState(task?.script ?? scripts.find((s) => /Export-DeviceHealthReport/i.test(s)) ?? scripts[0] ?? "");
  const [args, setArgs] = useState(task?.arguments ?? "");
  const [kind, setKind] = useState<TaskTrigger["kind"]>(task?.trigger.kind ?? "daily");
  const [at, setAt] = useState(task?.trigger.at ?? "07:00");
  const [date, setDate] = useState(task?.trigger.date?.slice(0, 10) ?? new Date(engine.now()).toISOString().slice(0, 10));
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trigger: TaskTrigger = { kind, at: kind === "hourly" ? `00:${at.split(":")[1] ?? "00"}` : at, date: kind === "once" ? new Date(`${date}T00:00:00`).toISOString() : undefined };
    let saved = task?.id ?? "";
    const err = formAction(
      () => {
        if (task) {
          engine.updateTask(task.id, { trigger, script, description, enabled }, TASKS);
        } else {
          const r = engine.registerTask({ name, description, script, arguments: args.trim() || undefined, trigger, enabled }, TASKS);
          if ("id" in r) saved = r.id;
        }
      },
      { message: task ? `Saved '${task.name}'` : `Registered '${name}'`, command: task ? `Set-ScheduledTask -TaskName ${psQuote(task.name)}` : `Register-ScheduledTask -TaskName ${psQuote(name)}` },
    );
    setError(err);
    if (!err) {
      onOpenChange(false);
      if (saved) onSaved(saved);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>{task ? `Edit '${task.name}'` : "New scheduled task"}</DialogTitle>
            <DialogDescription>{task ? "Changes apply from the next run." : "The task runs as your current persona's account, on lab time."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-n`}>Name</Label>
              <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} disabled={Boolean(task)} required autoComplete="off" />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-d`}>Description</Label>
              <Input id={`${id}-d`} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-s`}>Script in C:\Lab</Label>
              <Select value={script} onValueChange={setScript}>
                <SelectTrigger id={`${id}-s`} className="w-full">
                  <SelectValue placeholder="Choose a script" />
                </SelectTrigger>
                <SelectContent position="popper">
                  {scripts.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-a`}>Arguments</Label>
              <Input id={`${id}-a`} value={args} onChange={(e) => setArgs(e.target.value)} disabled={Boolean(task)} placeholder="-Department Finance" className="ns-mono" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-k`}>Trigger</Label>
              <Select value={kind} onValueChange={(v) => setKind(v as TaskTrigger["kind"])}>
                <SelectTrigger id={`${id}-k`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="hourly">Hourly</SelectItem>
                  <SelectItem value="once">Once</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-at`}>{kind === "hourly" ? "Starting at (minutes past the hour are used)" : "At (lab time)"}</Label>
              <Input id={`${id}-at`} type="time" value={at} onChange={(e) => setAt(e.target.value)} required />
            </div>
            {kind === "once" && (
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-date`}>Date</Label>
                <Input id={`${id}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
              </div>
            )}
            <div className="flex items-center gap-2 sm:col-span-2">
              <Checkbox id={`${id}-en`} checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} />
              <Label htmlFor={`${id}-en`} className="font-normal">
                Enabled
              </Label>
            </div>
          </div>
          {scripts.length === 0 && <p className="text-sm">C:\Lab has no .ps1 or .py scripts yet. Create one in the Terminal editor first.</p>}
          {error && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!script}>
              {task ? "Save" : "Register task"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
