import { useId, useState, type FormEvent } from "react";
import { AZ } from "@/components/azure/shared";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import { canRead, getResource, policyCompliance, principalIdsFor, rgScope, ROLE_DEFINITIONS, scopeContains, scopeLabel, subscriptionScope } from "@/lab/azure";
import { cloudGroupByName, findCloudUser, principalName } from "@/lab/entra";
import type { AzLock, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { engine } from "@/state/lab";

function scopes(world: World, userId: string): { value: string; label: string }[] {
  const az = world.azure;
  return [
    { value: subscriptionScope(az), label: `Subscription: ${az.subscriptionName}` },
    ...az.resourceGroups.filter((g) => canRead(world, userId, rgScope(az, g.name))).map((g) => ({ value: rgScope(az, g.name), label: `Resource group: ${g.name}` })),
  ];
}

function ScopeSelect({ id, world, userId, value, onChange }: { id: string; world: World; userId: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Scope</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-80 max-w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {scopes(world, userId).map((s) => (
            <SelectItem key={s.value} value={s.value}>
              {s.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// ------------------------------------------------------------ access control
export function AccessTab({ world, userId }: { world: World; userId: string }) {
  const id = useId();
  const az = world.azure;
  const t = world.entra;
  const confirm = useConfirm();
  const [scope, setScope] = useState(subscriptionScope(az));
  const [who, setWho] = useState("");
  const [role, setRole] = useState("Reader");
  const [error, setError] = useState<string | null>(null);
  const mine = principalIdsFor(world, userId);
  const myRoles = az.roleAssignments.filter((a) => mine.includes(a.principalId));
  const here = az.roleAssignments.filter((a) => scopeContains(a.scope, scope) || scopeContains(scope, a.scope)).sort((a, b) => a.scope.length - b.scope.length || a.role.localeCompare(b.role));
  const add = (event: FormEvent) => {
    event.preventDefault();
    const target = findCloudUser(t, who) ?? cloudGroupByName(t, who);
    if (!target) {
      setError(`No user or group matches '${who}'.`);
      return;
    }
    const problem = formAction(() => engine.azure.createRoleAssignment(target.id, role, scope, AZ), {
      message: `${role} assigned to ${principalName(t, target.id)} at ${scopeLabel(az, scope)}.`,
      command: `New-AzRoleAssignment -ObjectId ${target.id} -RoleDefinitionName '${role}' -Scope ${scope}`,
    });
    setError(problem);
    if (!problem) setWho("");
  };
  return (
    <div className="space-y-6">
      <Section title="Your access">
        {myRoles.length === 0 ? (
          <p className="text-sm">You have no Azure role assignments.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {myRoles.map((a) => (
              <li key={a.id} className="px-3 py-1.5">
                {a.role} at {scopeLabel(az, a.scope)}
                {a.principalId !== userId ? ` (through ${principalName(t, a.principalId)})` : ""}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Role assignments">
        <ScopeSelect id={`${id}-scope`} world={world} userId={userId} value={scope} onChange={setScope} />
        <Table aria-label="Role assignments at this scope" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Principal</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Scope</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {here.map((a) => {
              const inherited = a.scope.toLowerCase() !== scope.toLowerCase();
              const below = scopeContains(scope, a.scope) && inherited;
              return (
                <TableRow key={a.id}>
                  <TableCell className="whitespace-normal">
                    {principalName(t, a.principalId)}
                    <span className="block text-xs">{t.users[a.principalId] ? "User" : t.groups[a.principalId] ? "Group" : "Unknown (deleted?)"}</span>
                  </TableCell>
                  <TableCell>{a.role}</TableCell>
                  <TableCell className="whitespace-normal">{inherited ? `${below ? "Child" : "Inherited"}: ${scopeLabel(az, a.scope)}` : "This scope"}</TableCell>
                  <TableCell>
                    {!inherited && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          const ok = await confirm({ title: `Remove ${a.role} from ${principalName(t, a.principalId)}?`, description: `At ${scopeLabel(az, a.scope)}.`, confirmLabel: "Remove assignment", destructive: true });
                          if (ok) labAction(() => engine.azure.removeRoleAssignment(a.id, AZ), { message: `${a.role} removed from ${principalName(t, a.principalId)}.` });
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-who`}>User or group</Label>
            <Input id={`${id}-who`} list={`${id}-names`} value={who} onChange={(e) => setWho(e.target.value)} className="w-64" autoComplete="off" spellCheck={false} />
            <datalist id={`${id}-names`}>
              {Object.values(t.groups)
                .filter((g) => g.source === "cloud")
                .map((g) => (
                  <option key={g.id} value={g.displayName} />
                ))}
              {Object.values(t.users)
                .filter((u) => u.source === "cloud" && !u.deletedAt)
                .map((u) => (
                  <option key={u.id} value={u.userPrincipalName} />
                ))}
            </datalist>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-role`}>Role</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger id={`${id}-role`} className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLE_DEFINITIONS.map((r) => (
                  <SelectItem key={r.id} value={r.name}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" size="sm" variant="outline">
            Add role assignment
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-sm break-words text-red-800 dark:text-red-300">
            {error}
          </p>
        )}
      </Section>
      <Section title="Roles in this lab">
        <ul className="divide-y rounded-md border text-sm">
          {ROLE_DEFINITIONS.map((r) => (
            <li key={r.id} className="px-3 py-2">
              <span className="font-medium">{r.name}</span>: {r.description}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------ policy & locks
export function GovernanceTab({ world, userId }: { world: World; userId: string }) {
  const id = useId();
  const az = world.azure;
  const confirm = useConfirm();
  const [scope, setScope] = useState(subscriptionScope(az));
  const [name, setName] = useState("");
  const [level, setLevel] = useState<AzLock["level"]>("CanNotDelete");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const compliance = policyCompliance(az)
    .filter((r) => canRead(world, userId, r.resourceId))
    .sort((a, b) => Number(a.compliant) - Number(b.compliant) || a.name.localeCompare(b.name));
  const add = (event: FormEvent) => {
    event.preventDefault();
    const problem = formAction(() => engine.azure.createLock({ name, level, scope, notes }, AZ), { message: `${level} lock '${name.trim()}' created.`, command: `New-AzResourceLock -LockName ${name.trim()} -LockLevel ${level} -Scope ${scope} -Force` });
    setError(problem);
    if (!problem) {
      setName("");
      setNotes("");
    }
  };
  return (
    <div className="space-y-6">
      <Section title="Resource locks">
        <p className="text-sm">CanNotDelete blocks deletes (including deleting a single NSG rule from the portal) but allows changes. ReadOnly blocks changes too. Only Owner and User Access Administrator can add or remove locks.</p>
        {az.locks.length === 0 ? (
          <p className="text-sm">No locks.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {az.locks.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="mr-auto min-w-0">
                  <span className="font-medium">{l.name}</span> on {scopeLabel(az, l.scope)}
                  {l.notes && <span className="block text-xs">{l.notes}</span>}
                </span>
                <StatusBadge tone={l.level === "ReadOnly" ? "warning" : "info"}>{l.level}</StatusBadge>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    const ok = await confirm({ title: `Remove the lock ${l.name}?`, description: "Resources under it can then be deleted.", confirmLabel: "Remove lock", destructive: true });
                    if (ok) labAction(() => engine.azure.removeLock(l.id, AZ), { message: `Lock ${l.name} removed.`, command: `Remove-AzResourceLock -LockId ${l.id} -Force` });
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <ScopeSelect id={`${id}-scope`} world={world} userId={userId} value={scope} onChange={setScope} />
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Lock name</Label>
            <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} className="w-48" autoComplete="off" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-level`}>Type</Label>
            <Select value={level} onValueChange={(v) => setLevel(v as AzLock["level"])}>
              <SelectTrigger id={`${id}-level`} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="CanNotDelete">Delete</SelectItem>
                <SelectItem value="ReadOnly">Read-only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-notes`}>Notes</Label>
            <Input id={`${id}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-56" autoComplete="off" />
          </div>
          <Button type="submit" size="sm" variant="outline">
            Add lock
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-sm break-words text-red-800 dark:text-red-300">
            {error}
          </p>
        )}
      </Section>
      <Section title="Policy assignments">
        <ul className="divide-y rounded-md border text-sm">
          {az.policies.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="mr-auto">{p.displayName}</span>
              <StatusBadge tone={p.effect === "Deny" ? "warning" : "info"}>{p.effect}</StatusBadge>
              <span className="text-xs">{scopeLabel(az, p.scope)}</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={`Compliance (${compliance.filter((c) => !c.compliant).length} non-compliant)`}>
        <Table aria-label="Policy compliance" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Resource</TableHead>
              <TableHead>Policy</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Reason</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {compliance.map((c) => (
              <TableRow key={`${c.assignment.id}-${c.resourceId}`}>
                <TableCell className="break-all whitespace-normal">{c.name}</TableCell>
                <TableCell className="whitespace-normal">{c.assignment.displayName}</TableCell>
                <TableCell>
                  <StatusBadge tone={c.compliant ? "success" : "danger"}>{c.compliant ? "Compliant" : "Non-compliant"}</StatusBadge>
                </TableCell>
                <TableCell className="whitespace-normal">{c.reason}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
    </div>
  );
}

// ----------------------------------------------------------- activity log
export function ActivityTab({ world, userId }: { world: World; userId: string }) {
  const id = useId();
  const az = world.azure;
  const [status, setStatus] = useState("all");
  const [group, setGroup] = useState("all");
  const list = az.activity
    .slice()
    .reverse()
    .filter((a) => canRead(world, userId, a.resourceGroup ? rgScope(az, a.resourceGroup) : subscriptionScope(az)))
    .filter((a) => (status === "all" || a.status === status) && (group === "all" || a.resourceGroup === group));
  const groups = [...new Set(az.activity.map((a) => a.resourceGroup).filter(Boolean))].sort();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-s`}>Status</Label>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger id={`${id}-s`} className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="Succeeded">Succeeded</SelectItem>
              <SelectItem value="Failed">Failed</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-g`}>Resource group</Label>
          <Select value={group} onValueChange={setGroup}>
            <SelectTrigger id={`${id}-g`} className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs">
          {list.length} {list.length === 1 ? "event" : "events"}, newest first. Every change, refusal and lock or policy block is recorded.
        </p>
      </div>
      {list.length === 0 ? (
        <p className="text-sm">No activity matches.</p>
      ) : (
        <Table aria-label="Activity log" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Operation</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Resource</TableHead>
              <TableHead>Initiated by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.slice(0, 100).map((a) => {
              const r = getResource(az, a.resourceId);
              const tail = a.resourceId.split("/").slice(-2).join("/");
              return (
                <TableRow key={a.seq}>
                  <TableCell>{formatDateTime(a.at)}</TableCell>
                  <TableCell className="ns-mono text-xs break-all whitespace-normal">{a.operation}</TableCell>
                  <TableCell>
                    <StatusBadge tone={a.status === "Succeeded" ? "success" : "danger"}>
                      {a.status}
                      {a.errorCode ? ` (${a.errorCode})` : ""}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="break-all whitespace-normal">
                    {r?.name ?? tail}
                    {a.resourceGroup && <span className="block text-xs">{a.resourceGroup}</span>}
                  </TableCell>
                  <TableCell className="ns-mono text-xs break-all whitespace-normal">{a.caller}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
