import { useId, useState, type FormEvent, type ReactNode } from "react";
import { UserPlusIcon } from "lucide-react";
import { Facts, Section, SignInTool, SourceBadge } from "@/components/identity/shared";
import { signInTone, ENTRA } from "@/lib/identity-ui";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import { CLIENT_APP_LABEL, directGroupsOf, directoryRolesOf, INITIAL_DOMAIN, licencesOf } from "@/lab/entra";
import { AUTH_METHOD_LABEL, generateTemporaryPassword } from "@/lab/entra-ops";
import type { CloudUser, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime, psQuote } from "@/lib/lab-format";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

type Filter = "all" | "synced" | "cloud" | "guest" | "deleted";

const FILTER_LABEL: Record<Filter, string> = { all: "All users", synced: "Synced from AD", cloud: "Cloud only", guest: "Guests", deleted: "Deleted users" };
const USAGE_LOCATIONS = [
  ["GB", "United Kingdom"],
  ["IE", "Ireland"],
  ["FR", "France"],
  ["DE", "Germany"],
  ["NL", "Netherlands"],
  ["US", "United States"],
] as const;

function matches(u: CloudUser, filter: Filter, q: string): boolean {
  if (filter === "deleted" ? !u.deletedAt : u.deletedAt) return false;
  if (filter === "synced" && u.source !== "synced") return false;
  if (filter === "cloud" && (u.source !== "cloud" || u.userType === "Guest")) return false;
  if (filter === "guest" && u.userType !== "Guest") return false;
  if (!q) return true;
  return [u.displayName, u.userPrincipalName, u.department ?? "", u.jobTitle ?? ""].some((v) => v.toLowerCase().includes(q));
}

export function UsersTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string | null) => void }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const t = world.entra;
  const q = query.trim().toLowerCase();
  const list = Object.values(t.users)
    .filter((u) => matches(u, filter, q))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const selected = (selectedId && t.users[selectedId]) || undefined;

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-3 lg:w-80 lg:shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-list`} className="mr-auto text-sm font-semibold">
            Users
          </h2>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <UserPlusIcon aria-hidden="true" />
            New user
          </Button>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-q`}>Search</Label>
            <Input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-f`}>Show</Label>
            <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
              <SelectTrigger id={`${id}-f`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                  <SelectItem key={f} value={f}>
                    {FILTER_LABEL[f]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <ul className="space-y-px" aria-label="Matching users">
          {list.slice(0, 40).map((u) => {
            const lic = licencesOf(t, u.id);
            return (
              <li key={u.id}>
                <button
                  type="button"
                  aria-current={u.id === selected?.id ? "true" : undefined}
                  onClick={() => onSelect(u.id)}
                  className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", u.id === selected?.id ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{u.displayName}</span>
                    <span className="block text-xs break-all">{u.userPrincipalName}</span>
                  </span>
                  {!u.accountEnabled && !u.deletedAt && <StatusBadge tone="neutral">Blocked</StatusBadge>}
                  {lic.some((l) => l.error) && <StatusBadge tone="danger">Licence error</StatusBadge>}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="px-1 text-xs">{list.length > 40 ? `Showing 40 of ${list.length}; search to narrow the list.` : `${list.length} ${list.length === 1 ? "user" : "users"}`}</p>
      </aside>
      <div className="min-w-0 flex-1">
        {selected ? <UserDetail key={selected.id} world={world} user={selected} /> : <p className="text-sm">Select a user to see their account, licences, groups, roles and sign-in methods.</p>}
      </div>
      <NewUserDialog open={creating} onOpenChange={setCreating} onCreated={onSelect} />
    </div>
  );
}

function UserDetail({ world, user }: { world: World; user: CloudUser }) {
  const t = world.entra;
  const confirm = useConfirm();
  const [password, setPassword] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [skuToAdd, setSkuToAdd] = useState(t.skus[0]?.skuPartNumber ?? "");
  const id = useId();
  const licences = licencesOf(t, user.id);
  const groups = directGroupsOf(t, user.id);
  const roles = directoryRolesOf(t, user.id);
  const signIns = t.signIns.filter((s) => s.userId === user.id).slice(-5).reverse();
  const synced = user.source === "synced";
  const upn = psQuote(user.userPrincipalName);

  const resetPassword = async () => {
    const ok = await confirm({ title: `Reset ${user.displayName}'s password?`, description: "A temporary password is generated and shown once. Their existing sessions are revoked.", confirmLabel: "Reset password" });
    if (!ok) return;
    const temp = generateTemporaryPassword();
    if (labAction(() => engine.entra.resetPassword(user.id, temp, ENTRA), { message: `Password reset for ${user.userPrincipalName}.`, command: `Update-MgUser -UserId ${upn} -PasswordProfile @{ ForceChangePasswordNextSignIn = $true; Password = $temp }` })) setPassword(temp);
  };
  const toggleBlock = () =>
    labAction(() => engine.entra.updateUser(user.id, { accountEnabled: !user.accountEnabled }, ENTRA), {
      message: `${user.userPrincipalName} sign-in ${user.accountEnabled ? "blocked" : "allowed"}.`,
      command: `Update-MgUser -UserId ${upn} -AccountEnabled:$${user.accountEnabled ? "false" : "true"}`,
    });
  const remove = async () => {
    const ok = await confirm({ title: `Delete ${user.displayName}?`, description: "The account goes to Deleted users and can be restored for 30 days.", confirmLabel: "Delete user", destructive: true });
    if (ok) labAction(() => engine.entra.deleteUser(user.id, ENTRA), { message: `${user.userPrincipalName} deleted.`, command: `Remove-MgUser -UserId ${upn}` });
  };
  const revoke = async () => {
    const ok = await confirm({ title: `Revoke ${user.displayName}'s sessions?`, description: "Refresh tokens and session cookies are invalidated, so every app asks them to sign in again.", confirmLabel: "Revoke sessions" });
    if (ok) labAction(() => engine.entra.revokeSessions(user.id, ENTRA), { message: `Sessions revoked for ${user.userPrincipalName}.`, command: `Revoke-MgUserSignInSession -UserId ${upn}` });
  };
  const requireReregister = async () => {
    const ok = await confirm({ title: "Require MFA registration again?", description: `Every MFA method for ${user.displayName} is removed. They register again at their next sign-in.`, confirmLabel: "Remove methods", destructive: true });
    if (ok) labAction(() => engine.entra.removeAuthMethods(user.id, "all", ENTRA), { message: `MFA methods removed for ${user.userPrincipalName}.` });
  };
  const setUsage = (value: string) =>
    labAction(() => engine.entra.updateUser(user.id, { usageLocation: value === "none" ? null : value }, ENTRA), {
      message: `Usage location for ${user.userPrincipalName} set to ${value === "none" ? "not set" : value}.`,
      command: `Update-MgUser -UserId ${upn} -UsageLocation ${value === "none" ? "$null" : value}`,
    });

  return (
    <article aria-labelledby={`${id}-name`} className="space-y-5">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-name`} className="mr-auto text-lg font-semibold break-words">
            {user.displayName}
          </h2>
          <SourceBadge user={user} />
          {user.deletedAt ? <StatusBadge tone="danger">Deleted</StatusBadge> : user.accountEnabled ? <StatusBadge tone="success">Sign-in allowed</StatusBadge> : <StatusBadge tone="neutral">Sign-in blocked</StatusBadge>}
        </div>
        <p className="ns-mono text-sm break-all">{user.userPrincipalName}</p>
        {synced && <p className="text-sm">Synced from Active Directory: most properties, the password and sign-in status are managed there and arrive with the next sync. Usage location, licences and MFA are managed here.</p>}
        <div className="flex flex-wrap gap-2">
          {user.deletedAt ? (
            <Button size="sm" onClick={() => labAction(() => engine.entra.restoreUser(user.id, ENTRA), { message: `${user.userPrincipalName} restored.`, command: `Restore-MgDirectoryDeletedItem -DirectoryObjectId ${user.id}` })}>
              Restore user
            </Button>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={() => setTesting((v) => !v)} aria-expanded={testing}>
                Test sign-in
              </Button>
              <Button size="sm" variant="outline" onClick={() => void revoke()}>
                Revoke sessions
              </Button>
              {!synced && (
                <>
                  <Button size="sm" variant="outline" onClick={() => void resetPassword()}>
                    Reset password
                  </Button>
                  <Button size="sm" variant="outline" onClick={toggleBlock}>
                    {user.accountEnabled ? "Block sign-in" : "Allow sign-in"}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-red-800 dark:text-red-300" onClick={() => void remove()}>
                    Delete
                  </Button>
                </>
              )}
            </>
          )}
        </div>
        {password && (
          <div role="status" className="rounded-md border border-amber-700/40 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
            <p>
              Temporary password (shown once, not stored): <span className="ns-mono font-semibold">{password}</span>
            </p>
            <Button size="sm" variant="ghost" className="mt-1" onClick={() => setPassword(null)}>
              Hide
            </Button>
          </div>
        )}
      </header>
      {testing && !user.deletedAt && <SignInTool world={world} initialUpn={user.userPrincipalName} title={`Test a sign-in as ${user.displayName}`} />}

      <Section title="Properties">
        <Facts
          rows={[
            ["Object ID", <span className="ns-mono text-xs break-all">{user.id}</span>],
            ["User type", user.userType],
            ["Job title", user.jobTitle],
            ["Department", user.department],
            ["Office", user.officeLocation],
            ["Employee ID", user.employeeId],
            [
              "Usage location",
              user.deletedAt ? (
                user.usageLocation
              ) : (
                <Select value={user.usageLocation ?? "none"} onValueChange={setUsage}>
                  <SelectTrigger size="sm" className="h-7 w-48" aria-label="Usage location">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not set</SelectItem>
                    {USAGE_LOCATIONS.map(([code, name]) => (
                      <SelectItem key={code} value={code}>
                        {name} ({code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ),
            ],
            ["Created", formatDateTime(user.created)],
            ["Sessions valid from", user.sessionsRevokedAt ? formatDateTime(user.sessionsRevokedAt) : "Account creation"],
            ...(synced
              ? ([
                  ["On-premises account", user.onPremisesSamAccountName],
                  ["On-premises DN", <span className="ns-mono text-xs break-all">{user.onPremisesDistinguishedName}</span>],
                  ["Source anchor (immutable ID)", <span className="ns-mono text-xs break-all">{user.onPremisesImmutableId}</span>],
                  ["Last synced", formatDateTime(user.onPremisesLastSyncDateTime)],
                ] as [string, ReactNode][])
              : ([["Password last changed", formatDateTime(user.passwordChangedAt ?? user.created)]] as [string, ReactNode][])),
            ...(user.deletedAt ? ([["Deleted", formatDateTime(user.deletedAt)]] as [string, ReactNode][]) : []),
          ]}
        />
      </Section>

      <Section title="Licences">
        {licences.length === 0 ? (
          <p className="text-sm">No licences. Without one, Microsoft 365 apps aren't available even after a successful sign-in.</p>
        ) : (
          <Table aria-label="Licences" className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>Product</TableHead>
                <TableHead>Assignment</TableHead>
                <TableHead>State</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {licences.map((l) => (
                <TableRow key={l.sku.skuId}>
                  <TableCell>{l.sku.name}</TableCell>
                  <TableCell className="whitespace-normal">{[l.direct ? "Direct" : "", ...l.groupIds.map((g) => `Inherited from ${t.groups[g]?.displayName ?? g}`)].filter(Boolean).join("; ")}</TableCell>
                  <TableCell>{l.active ? <StatusBadge tone="success">Active</StatusBadge> : <StatusBadge tone="danger">Error: no seats left</StatusBadge>}</TableCell>
                  <TableCell>
                    {l.direct && !user.deletedAt && (
                      <Button size="sm" variant="ghost" onClick={() => labAction(() => engine.entra.setLicence(user.id, l.sku.skuPartNumber, false, ENTRA), { message: `Direct ${l.sku.name} removed from ${user.userPrincipalName}.`, command: `Set-MgUserLicense -UserId ${upn} -AddLicenses @() -RemoveLicenses @('${l.sku.skuId}')` })}>
                        Remove direct
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {!user.deletedAt && (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const sku = t.skus.find((s) => s.skuPartNumber === skuToAdd);
              if (sku) labAction(() => engine.entra.setLicence(user.id, sku.skuPartNumber, true, ENTRA), { message: `${sku.name} assigned to ${user.userPrincipalName}.`, command: `Set-MgUserLicense -UserId ${upn} -AddLicenses @(@{ SkuId = '${sku.skuId}' }) -RemoveLicenses @()` });
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-sku`}>Assign a licence directly</Label>
              <Select value={skuToAdd} onValueChange={setSkuToAdd}>
                <SelectTrigger id={`${id}-sku`} className="w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {t.skus.map((s) => (
                    <SelectItem key={s.skuId} value={s.skuPartNumber}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" size="sm" variant="outline">
              Assign
            </Button>
          </form>
        )}
      </Section>

      <Section title={`Groups (${groups.length})`}>
        {groups.length === 0 ? (
          <p className="text-sm">Not a direct member of any group.</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <li key={g.id}>
                <StatusBadge tone={g.source === "synced" ? "info" : "neutral"}>
                  {g.displayName}
                  {g.licences.length ? " (licensing)" : ""}
                </StatusBadge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Directory roles">
        {roles.length === 0 ? <p className="text-sm">No administrator roles.</p> : <p className="text-sm">{roles.join(", ")}</p>}
      </Section>

      <Section
        title="Authentication methods"
        actions={
          !user.deletedAt && user.authMethods.length > 0 ? (
            <Button size="sm" variant="outline" onClick={() => void requireReregister()}>
              Require re-registration
            </Button>
          ) : undefined
        }
      >
        <ul className="divide-y rounded-md border text-sm">
          <li className="px-3 py-1.5">Password{synced ? " (synchronised from Active Directory by password hash sync)" : ""}</li>
          {user.authMethods.map((m) => (
            <li key={m} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              <span className="mr-auto">{AUTH_METHOD_LABEL[m]}</span>
              {!user.deletedAt && (
                <Button size="sm" variant="ghost" onClick={() => labAction(() => engine.entra.removeAuthMethods(user.id, [m], ENTRA), { message: `${AUTH_METHOD_LABEL[m]} removed for ${user.userPrincipalName}.` })}>
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
        {user.authMethods.length === 0 && <p className="text-sm">No MFA method registered: policies that require MFA interrupt their sign-in until they register one.</p>}
      </Section>

      <Section title="Recent sign-ins">
        {signIns.length === 0 ? (
          <p className="text-sm">No sign-ins recorded.</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm">
            {signIns.map((s) => (
              <li key={s.seq} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                <StatusBadge tone={signInTone(s.status)}>{s.status}</StatusBadge>
                <span className="min-w-0 flex-1">
                  {s.app} from {s.location}, {s.country} ({CLIENT_APP_LABEL[s.clientApp]}){s.errorCode ? `: AADSTS${s.errorCode}` : ""}
                </span>
                <span className="text-xs">{formatDateTime(s.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </article>
  );
}

function NewUserDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [prefix, setPrefix] = useState("");
  const [location, setLocation] = useState("GB");
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ upn: string; password: string } | null>(null);
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setName("");
      setPrefix("");
      setError(null);
      setCreated(null);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const upn = `${prefix.trim()}@${INITIAL_DOMAIN}`;
    const pw = generateTemporaryPassword();
    let newId = "";
    const problem = formAction(
      () => {
        const r = engine.entra.createUser({ displayName: name, userPrincipalName: upn, password: pw, usageLocation: location }, ENTRA);
        if ("id" in r) newId = r.id;
      },
      { message: `${upn} created.`, command: `New-MgUser -DisplayName ${psQuote(name)} -UserPrincipalName ${upn} -MailNickname ${prefix.trim()} -AccountEnabled -UsageLocation ${location} -PasswordProfile @{ Password = $temp }` },
    );
    setError(problem);
    if (!problem) {
      setCreated({ upn, password: pw });
      if (newId) onCreated(newId);
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New cloud-only user</DialogTitle>
          <DialogDescription>Staff accounts are created in Active Directory and synced. Use this for cloud-only accounts such as admins or service mailboxes.</DialogDescription>
        </DialogHeader>
        {created ? (
          <div role="status" className="space-y-2 text-sm">
            <p>
              Created <span className="ns-mono">{created.upn}</span>.
            </p>
            <p>
              Temporary password (shown once, not stored): <span className="ns-mono font-semibold">{created.password}</span>
            </p>
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-name`}>Display name</Label>
              <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-upn`}>User name</Label>
              <div className="flex flex-wrap items-center gap-1">
                <Input id={`${id}-upn`} value={prefix} onChange={(e) => setPrefix(e.target.value)} required className="w-48" autoComplete="off" spellCheck={false} aria-describedby={`${id}-domain`} />
                <span id={`${id}-domain`} className="ns-mono text-sm">
                  @{INITIAL_DOMAIN}
                </span>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-loc`}>Usage location</Label>
              <Select value={location} onValueChange={setLocation}>
                <SelectTrigger id={`${id}-loc`} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {USAGE_LOCATIONS.map(([code, label]) => (
                    <SelectItem key={code} value={code}>
                      {label} ({code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-800 dark:text-red-300">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit">Create user</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
