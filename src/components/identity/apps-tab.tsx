import { useId, useState, type FormEvent } from "react";
import { Section } from "@/components/identity/shared";
import { ENTRA } from "@/lib/identity-ui";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import { cloudGroupByName, findCloudUser, principalName } from "@/lab/entra";
import type { AppRegistration, EnterpriseApp, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDate } from "@/lib/lab-format";
import type { Tone } from "@/lib/tone";
import { engine } from "@/state/lab";

const DAY = 86_400_000;

function secretState(expires: string, nowMs: number): { tone: Tone; label: string } {
  const days = Math.ceil((Date.parse(expires) - nowMs) / DAY);
  if (days < 0) return { tone: "danger", label: `Expired ${-days} day${days === -1 ? "" : "s"} ago` };
  if (days <= 30) return { tone: "warning", label: `Expires in ${days} day${days === 1 ? "" : "s"}` };
  return { tone: "success", label: "Current" };
}

function AssignmentEditor({ world, app }: { world: World; app: EnterpriseApp }) {
  const id = useId();
  const t = world.entra;
  const [who, setWho] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const target = findCloudUser(t, who) ?? cloudGroupByName(t, who);
    if (!target) {
      setError(`No user or group matches '${who}'.`);
      return;
    }
    const problem = formAction(() => engine.entra.setAppAssignment(app.key, target.id, true, ENTRA), { message: `${principalName(t, target.id)} assigned to ${app.name}.` });
    setError(problem);
    if (!problem) setWho("");
  };
  return (
    <div className="space-y-2">
      <ul className="flex flex-wrap gap-1.5">
        {app.assignedPrincipalIds.map((pid) => (
          <li key={pid} className="flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
            {principalName(t, pid)}
            <Button size="sm" variant="ghost" className="h-6 px-1.5" onClick={() => labAction(() => engine.entra.setAppAssignment(app.key, pid, false, ENTRA), { message: `${principalName(t, pid)} removed from ${app.name}.` })} aria-label={`Remove ${principalName(t, pid)} from ${app.name}`}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-who`}>Assign a user or group</Label>
          <Input id={`${id}-who`} list={`${id}-names`} value={who} onChange={(e) => setWho(e.target.value)} className="w-64" autoComplete="off" spellCheck={false} />
          <datalist id={`${id}-names`}>
            {Object.values(t.groups).map((g) => (
              <option key={g.id} value={g.displayName} />
            ))}
          </datalist>
        </div>
        <Button type="submit" size="sm" variant="outline">
          Assign
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-800 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

function SecretForm({ reg }: { reg: AppRegistration }) {
  const id = useId();
  const [name, setName] = useState("");
  const [months, setMonths] = useState("12");
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    let value: string | null = null;
    const problem = formAction(
      () => {
        const r = engine.entra.addAppSecret(reg.id, name, Number(months), ENTRA);
        if ("secretText" in r) value = r.secretText;
      },
      { message: `New client secret added to ${reg.name}.` },
    );
    setError(problem);
    if (!problem) {
      setSecret(value);
      setName("");
    }
  };
  return (
    <div className="space-y-2">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-name`}>Description</Label>
          <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} className="w-56" autoComplete="off" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-exp`}>Expires</Label>
          <Select value={months} onValueChange={setMonths}>
            <SelectTrigger id={`${id}-exp`} className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["3", "6", "12", "24"].map((m) => (
                <SelectItem key={m} value={m}>
                  {m} months
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" size="sm" variant="outline">
          New client secret
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-800 dark:text-red-300">
          {error}
        </p>
      )}
      {secret && (
        <p role="status" className="rounded-md border border-amber-700/40 bg-amber-50 p-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
          Secret value (shown once, simulated): <span className="ns-mono font-semibold break-all">{secret}</span>. The application's configuration must be updated with it before the old secret expires.
        </p>
      )}
    </div>
  );
}

export function AppsTab({ world }: { world: World }) {
  const t = world.entra;
  const confirm = useConfirm();
  const nowMs = engine.now();
  return (
    <div className="space-y-8">
      <Section title="Enterprise applications">
        <p className="text-sm">When an app requires assignment, only assigned users (directly or through a group) can sign in to it; everyone else gets AADSTS50105.</p>
        <ul className="space-y-3">
          {t.apps.map((app) => (
            <li key={app.id} className="space-y-2 rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-auto font-medium">{app.name}</h3>
                <span className="text-xs">{app.publisher}</span>
                {app.assignmentRequired ? <StatusBadge tone="info">Assignment required</StatusBadge> : <StatusBadge tone="neutral">Open to all users</StatusBadge>}
              </div>
              <p className="ns-mono text-xs break-all">Application ID {app.appId}</p>
              {app.assignmentRequired && <AssignmentEditor world={world} app={app} />}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="App registrations">
        <p className="text-sm">Client secrets expire. When one does, the app can't get tokens and its integration fails until someone adds a new secret and updates the app.</p>
        <ul className="space-y-4">
          {t.appRegistrations.map((reg) => (
            <li key={reg.id} className="space-y-3 rounded-md border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="mr-auto font-medium">{reg.name}</h3>
                <span className="ns-mono text-xs break-all">Application ID {reg.appId}</span>
              </div>
              <Table aria-label={`Client secrets for ${reg.name}`} className="text-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>Description</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>State</TableHead>
                    <TableHead>
                      <span className="sr-only">Actions</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reg.secrets.map((s) => {
                    const state = secretState(s.expires, nowMs);
                    return (
                      <TableRow key={s.id}>
                        <TableCell>{s.displayName}</TableCell>
                        <TableCell>{formatDate(s.expires)}</TableCell>
                        <TableCell>
                          <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                        </TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              const ok = await confirm({ title: `Delete the secret '${s.displayName}'?`, description: "Anything still using it stops working immediately.", confirmLabel: "Delete secret", destructive: true });
                              if (ok) labAction(() => engine.entra.removeAppSecret(reg.id, s.id, ENTRA), { message: `Secret '${s.displayName}' deleted from ${reg.name}.` });
                            }}
                          >
                            Delete
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <SecretForm reg={reg} />
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
