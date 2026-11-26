import { useId, useState, type FormEvent } from "react";
import { Facts, Section } from "@/components/identity/shared";
import { ENTRA } from "@/lib/identity-ui";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { findCloudUser, groupMembers, licencesOf, SERVICE_PLAN_NAMES, skuCounts } from "@/lab/entra";
import type { CloudGroup, CloudUser, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime, psQuote } from "@/lib/lab-format";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

// ------------------------------------------------------------- groups
export function GroupsTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const t = world.entra;
  const q = query.trim().toLowerCase();
  const list = Object.values(t.groups)
    .filter((g) => !q || g.displayName.toLowerCase().includes(q) || (g.description ?? "").toLowerCase().includes(q))
    .sort((a, b) => Number(a.source === "synced") - Number(b.source === "synced") || a.displayName.localeCompare(b.displayName));
  const selected = (selectedId && t.groups[selectedId]) || list[0];
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-3 lg:w-80 lg:shrink-0">
        <h2 id={`${id}-list`} className="text-sm font-semibold">
          Groups
        </h2>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-q`}>Search</Label>
          <Input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
        </div>
        <ul className="space-y-px" aria-label="Matching groups">
          {list.map((g) => (
            <li key={g.id}>
              <button
                type="button"
                aria-current={g.id === selected?.id ? "true" : undefined}
                onClick={() => onSelect(g.id)}
                className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", g.id === selected?.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
              >
                <span className="min-w-0 flex-1 font-medium break-words">{g.displayName}</span>
                <span className="text-xs">{g.source === "synced" ? "Synced" : "Cloud"}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">{selected ? <GroupDetail key={selected.id} world={world} group={selected} /> : <p className="text-sm">No groups match.</p>}</div>
    </div>
  );
}

function GroupDetail({ world, group }: { world: World; group: CloudGroup }) {
  const id = useId();
  const t = world.entra;
  const [member, setMember] = useState("");
  const [error, setError] = useState<string | null>(null);
  const members = groupMembers(t, group);
  const synced = group.source === "synced";
  const add = (event: FormEvent) => {
    event.preventDefault();
    const u = findCloudUser(t, member) ?? Object.values(t.groups).find((g) => g.displayName.toLowerCase() === member.trim().toLowerCase());
    if (!u) {
      setError(`No user or group matches '${member}'.`);
      return;
    }
    const name = "userPrincipalName" in u ? (u as CloudUser).userPrincipalName : u.displayName;
    const problem = formAction(() => engine.entra.addGroupMember(group.id, u.id, ENTRA), { message: `${name} added to ${group.displayName}.`, command: `New-MgGroupMember -GroupId ${group.id} -DirectoryObjectId ${u.id}` });
    setError(problem);
    if (!problem) setMember("");
  };
  return (
    <article aria-labelledby={`${id}-name`} className="space-y-5">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-name`} className="mr-auto text-lg font-semibold break-words">
            {group.displayName}
          </h2>
          {synced ? <StatusBadge tone="info">Synced from AD</StatusBadge> : <StatusBadge tone="neutral">Cloud only</StatusBadge>}
          {group.licences.length > 0 && <StatusBadge tone="info">Group-based licensing</StatusBadge>}
        </div>
        {group.description && <p className="text-sm">{group.description}</p>}
        {synced && <p className="text-sm">Membership is managed in Active Directory ({group.onPremisesSamAccountName}) and copied here by Entra Connect.</p>}
      </header>
      <Facts
        rows={[
          ["Object ID", <span className="ns-mono text-xs break-all">{group.id}</span>],
          ["Type", group.securityEnabled ? "Security" : "Distribution"],
          ["Licences assigned", group.licences.map((l) => t.skus.find((s) => s.skuPartNumber === l)?.name ?? l).join(", ")],
          ["Last synced", synced ? formatDateTime(group.onPremisesLastSyncDateTime) : null],
        ]}
      />
      <Section title={`Members (${members.length})`}>
        {!synced && (
          <form onSubmit={add} className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-add`}>Add member (sign-in name or group)</Label>
              <Input id={`${id}-add`} list={`${id}-upns`} value={member} onChange={(e) => setMember(e.target.value)} className="w-72" autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
              <datalist id={`${id}-upns`}>
                {Object.values(t.users)
                  .filter((u) => !u.deletedAt)
                  .map((u) => (
                    <option key={u.id} value={u.userPrincipalName} />
                  ))}
              </datalist>
            </div>
            <Button type="submit" size="sm" variant="outline">
              Add
            </Button>
          </form>
        )}
        {error && (
          <p id={`${id}-error`} className="text-sm text-red-800 dark:text-red-300">
            {error}
          </p>
        )}
        {members.length === 0 ? (
          <p className="text-sm">No members.</p>
        ) : (
          <Table aria-label={`Members of ${group.displayName}`} className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Sign-in name</TableHead>
                <TableHead>Type</TableHead>
                {!synced && (
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.slice(0, 100).map((m) => {
                const isUser = "userPrincipalName" in m;
                const name = isUser ? (m as CloudUser).userPrincipalName : m.displayName;
                return (
                  <TableRow key={m.id}>
                    <TableCell>{m.displayName}</TableCell>
                    <TableCell className="ns-mono text-xs break-all whitespace-normal">{isUser ? (m as CloudUser).userPrincipalName : ""}</TableCell>
                    <TableCell>{isUser ? "User" : "Group"}</TableCell>
                    {!synced && (
                      <TableCell>
                        <Button size="sm" variant="ghost" onClick={() => labAction(() => engine.entra.removeGroupMember(group.id, m.id, ENTRA), { message: `${name} removed from ${group.displayName}.`, command: `Remove-MgGroupMemberDirectoryObjectByRef -GroupId ${group.id} -DirectoryObjectId ${m.id}` })}>
                          Remove
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {members.length > 100 && <p className="text-xs">Showing 100 of {members.length} members.</p>}
      </Section>
    </article>
  );
}

// ------------------------------------------------------------ licences
export function LicencesTab({ world, onOpenUser }: { world: World; onOpenUser: (id: string) => void }) {
  const t = world.entra;
  const errors = Object.values(t.users).filter((u) => !u.deletedAt && licencesOf(t, u.id).some((l) => l.error));
  const licensingGroups = Object.values(t.groups).filter((g) => g.licences.length > 0);
  return (
    <div className="space-y-6">
      <p className="text-sm">Licences come from subscriptions. Most staff get Microsoft 365 E3 through group-based licensing: membership of the synced Licence-M365-E3 group in Active Directory. A licence needs a usage location, and a subscription can run out of seats.</p>
      <div className="grid gap-4 md:grid-cols-2">
        {t.skus.map((sku) => {
          const c = skuCounts(t, sku);
          const pct = Math.min(100, Math.round((c.assigned / sku.seats) * 100));
          return (
            <section key={sku.skuId} aria-labelledby={`sku-${sku.skuId}`} className="space-y-3 rounded-md border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={`sku-${sku.skuId}`} className="mr-auto font-semibold">
                  {sku.name}
                </h2>
                <span className="ns-mono text-xs">{sku.skuPartNumber}</span>
              </div>
              <Progress value={pct} aria-label={`${sku.name}: ${c.assigned} of ${sku.seats} seats assigned`} />
              <p className="text-sm">
                {c.assigned} of {sku.seats} assigned, {c.available} available{c.errors ? `, ${c.errors} waiting for a seat (error)` : ""}.
              </p>
              <details className="text-sm">
                <summary className="cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">Service plans ({sku.servicePlans.length})</summary>
                <ul className="mt-1 list-disc pl-5">
                  {sku.servicePlans.map((sp) => (
                    <li key={sp}>{SERVICE_PLAN_NAMES[sp] ?? sp}</li>
                  ))}
                </ul>
              </details>
            </section>
          );
        })}
      </div>
      <Section title="Group-based assignments">
        <ul className="divide-y rounded-md border text-sm">
          {licensingGroups.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="mr-auto font-medium">{g.displayName}</span>
              <span>{g.licences.map((l) => t.skus.find((s) => s.skuPartNumber === l)?.name ?? l).join(", ")}</span>
              <span className="text-xs">{groupMembers(t, g).length} members</span>
            </li>
          ))}
        </ul>
      </Section>
      <Section title={`Assignment errors (${errors.length})`}>
        {errors.length === 0 ? (
          <p className="text-sm">No licence assignment errors.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {errors.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <button type="button" className="mr-auto rounded text-left text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => onOpenUser(u.id)}>
                  {u.displayName} ({u.userPrincipalName})
                </button>
                <StatusBadge tone="danger">No seats left</StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <p className="text-xs">PowerShell: {`Get-MgSubscribedSku | Format-Table SkuPartNumber,ConsumedUnits,PrepaidUnits`} · {`Get-MgUserLicenseDetail -UserId ${psQuote("pshah@northstar.test")}`}</p>
    </div>
  );
}
