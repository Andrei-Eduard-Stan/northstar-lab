import { useId, useState } from "react";
import { InfoIcon } from "lucide-react";
import { Facts, Section, SignInTool } from "@/components/identity/shared";
import { ENTRA, signInTone } from "@/lib/identity-ui";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import { CLIENT_APP_LABEL, cloudActor, entraAuthorize } from "@/lab/entra";
import type { CaPolicy, CaState, CloudSignInEntry, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { TONE_DOT, type Tone } from "@/lib/tone";
import { engine } from "@/state/lab";

const STATE_LABEL: Record<CaState, string> = { enabled: "On", enabledForReportingButNotEnforced: "Report-only", disabled: "Off" };
const STATE_TONE: Record<CaState, Tone> = { enabled: "success", enabledForReportingButNotEnforced: "info", disabled: "neutral" };

function describe(world: World, p: CaPolicy) {
  const t = world.entra;
  const groups = p.excludeGroupIds.map((g) => t.groups[g]?.displayName ?? g);
  const apps = p.includeApps === "all" ? "All cloud apps" : p.includeApps.map((k) => t.apps.find((a) => a.key === k)?.name ?? k).join(", ");
  const loc = p.locations ? `Any location except ${p.locations.exclude.map((id) => t.namedLocations.find((n) => n.id === id)?.name ?? id).join(", ")}` : "Any location";
  const clients = p.clientApps === "any" ? "Any client app" : p.clientApps.map((c) => CLIENT_APP_LABEL[c]).join(", ");
  const grant = p.grant === "block" ? "Block access" : p.grant === "mfa" ? "Require multifactor authentication" : p.grant === "compliant" ? "Require device to be marked as compliant" : "Require a compliant or hybrid joined device";
  const scopeGroups = (p.includeGroupIds ?? []).map((g) => t.groups[g]?.displayName ?? g);
  return { users: `${scopeGroups.length ? `Members of ${scopeGroups.join(", ")}` : p.includeUsers === "all" ? "All users" : "Users with administrator roles"}${groups.length ? `, excluding ${groups.join(", ")}` : ""}`, apps, loc, clients, grant };
}

// ------------------------------------------------------- Conditional Access
export function ConditionalAccessTab({ world }: { world: World }) {
  const t = world.entra;
  const confirm = useConfirm();
  const [editing, setEditing] = useState<CaPolicy | null>(null);
  const setState = async (p: CaPolicy, state: CaState) => {
    if (state === p.state) return;
    if (p.state === "enabled" && state !== "enabled") {
      const ok = await confirm({
        title: `${state === "disabled" ? "Turn off" : "Switch to report-only"}: ${p.name}?`,
        description: "This changes the policy for everyone it covers, not just one person. For a single exception, use the policy's exclusion group instead.",
        confirmLabel: state === "disabled" ? "Turn off" : "Report-only",
        destructive: true,
      });
      if (!ok) return;
    }
    labAction(() => engine.entra.updatePolicy(p.id, { state }, ENTRA), { message: `${p.name}: ${STATE_LABEL[state]}.`, command: `Update-MgIdentityConditionalAccessPolicy -ConditionalAccessPolicyId ${p.id} -State ${state}` });
  };
  return (
    <div className="space-y-6">
      <Alert>
        <InfoIcon aria-hidden="true" />
        <AlertTitle>Simulated security controls</AlertTitle>
        <AlertDescription>The lab evaluates these policies for every simulated sign-in. Simulated: no real MFA prompt or token is issued, and nothing reaches a real tenant.</AlertDescription>
      </Alert>
      <Section title="Policies">
        <ul className="space-y-3">
          {t.policies.map((p) => {
            const d = describe(world, p);
            return (
              <li key={p.id} className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="mr-auto font-medium break-words">{p.name}</h3>
                  <Select value={p.state} onValueChange={(v) => void setState(p, v as CaState)}>
                    <SelectTrigger size="sm" className="h-8 w-40" aria-label={`State of ${p.name}`}>
                      <span className="flex items-center gap-2">
                        <span aria-hidden="true" className={`size-2 rounded-full ${TONE_DOT[STATE_TONE[p.state]]}`} />
                        <SelectValue />
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="enabled">On</SelectItem>
                      <SelectItem value="enabledForReportingButNotEnforced">Report-only</SelectItem>
                      <SelectItem value="disabled">Off</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                    Exclusions
                  </Button>
                </div>
                <Facts
                  rows={[
                    ["Users", d.users],
                    ["Applications", d.apps],
                    ["Client apps", d.clients],
                    ["Locations", d.loc],
                    ["Grant", d.grant],
                    ["Last changed", formatDateTime(p.modified)],
                  ]}
                />
              </li>
            );
          })}
        </ul>
      </Section>
      <Section title="Named locations">
        <ul className="divide-y rounded-md border text-sm">
          {t.namedLocations.map((n) => (
            <li key={n.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="mr-auto font-medium">{n.name}</span>
              <span className="ns-mono text-xs">{n.kind === "ip" ? (n.ranges ?? []).join(", ") : `Countries: ${(n.countries ?? []).join(", ")}`}</span>
              {n.trusted && <StatusBadge tone="info">Trusted</StatusBadge>}
            </li>
          ))}
        </ul>
      </Section>
      <SignInTool world={world} title="What If and sign-in testing" />
      {editing && <ExclusionsDialog world={world} policy={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ExclusionsDialog({ world, policy, onClose }: { world: World; policy: CaPolicy; onClose: () => void }) {
  const id = useId();
  const [chosen, setChosen] = useState<string[]>(policy.excludeGroupIds);
  const [error, setError] = useState<string | null>(null);
  const groups = Object.values(world.entra.groups).sort((a, b) => Number(a.source === "synced") - Number(b.source === "synced") || a.displayName.localeCompare(b.displayName));
  const save = () => {
    const problem = formAction(() => engine.entra.updatePolicy(policy.id, { excludeGroupIds: chosen }, ENTRA), { message: `Exclusions for ${policy.name} updated.` });
    setError(problem);
    if (!problem) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Excluded groups: {policy.name}</DialogTitle>
          <DialogDescription>Members of these groups skip the policy entirely. Keep exclusions to break-glass accounts and approved exceptions.</DialogDescription>
        </DialogHeader>
        <fieldset className="grid gap-2">
          <legend className="sr-only">Groups excluded from {policy.name}</legend>
          {groups.map((g) => (
            <div key={g.id} className="flex items-center gap-2">
              <Checkbox id={`${id}-${g.id}`} checked={chosen.includes(g.id)} onCheckedChange={(v) => setChosen((c) => (v === true ? [...c, g.id] : c.filter((x) => x !== g.id)))} />
              <Label htmlFor={`${id}-${g.id}`} className="font-normal">
                {g.displayName} <span className="text-xs text-muted-foreground">({g.source === "synced" ? "synced" : "cloud"})</span>
              </Label>
            </div>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="text-sm text-red-800 dark:text-red-300">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save}>Save exclusions</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// --------------------------------------------------------------- sign-ins
type StatusFilter = "all" | "Success" | "Failure" | "Interrupted";

export function SignInsTab({ world, selectedUserId }: { world: World; selectedUserId: string | null }) {
  const id = useId();
  const t = world.entra;
  const preset = selectedUserId ? t.users[selectedUserId]?.userPrincipalName : undefined;
  const [query, setQuery] = useState(preset ?? "");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [openSeq, setOpenSeq] = useState<number | null>(null);
  const me = cloudActor(world, engine.personaId);
  const access = me ? entraAuthorize(t, me.id, "logs.read") : { allowed: false, reason: "The persona has no cloud account." };
  if (!access.allowed) {
    return (
      <div className="space-y-2 rounded-md border p-4">
        <h2 className="font-semibold">You can't read the sign-in logs</h2>
        <p className="text-sm">{access.reason} Switch persona, for example to the IT Support Analyst (Reports Reader) or Security Administrator.</p>
      </div>
    );
  }
  const q = query.trim().toLowerCase();
  const list = t.signIns
    .slice()
    .reverse()
    .filter((s) => (status === "all" || s.status === status) && (!q || s.userPrincipalName.toLowerCase().includes(q) || s.app.toLowerCase().includes(q) || s.ip.includes(q)));
  const open = list.find((s) => s.seq === openSeq);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-q`}>User, app or IP address</Label>
          <Input id={`${id}-q`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} className="w-72" autoComplete="off" />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-s`}>Status</Label>
          <Select value={status} onValueChange={(v) => setStatus(v as StatusFilter)}>
            <SelectTrigger id={`${id}-s`} className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="Success">Success</SelectItem>
              <SelectItem value="Failure">Failure</SelectItem>
              <SelectItem value="Interrupted">Interrupted</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs">
          {list.length} of {t.signIns.length} sign-ins (the log keeps the latest 300).
        </p>
      </div>
      {list.length === 0 ? (
        <p className="text-sm">No sign-ins match.</p>
      ) : (
        <Table aria-label="Sign-in log" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>User</TableHead>
              <TableHead>Application</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Conditional Access</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.slice(0, 100).map((s) => (
              <TableRow key={s.seq} aria-selected={s.seq === openSeq ? true : undefined} className={s.seq === openSeq ? "bg-muted" : undefined}>
                <TableCell>
                  <button type="button" className="rounded text-left text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenSeq(s.seq === openSeq ? null : s.seq)} aria-expanded={s.seq === openSeq}>
                    {formatDateTime(s.at)}
                  </button>
                </TableCell>
                <TableCell className="ns-mono text-xs break-all whitespace-normal">{s.userPrincipalName}</TableCell>
                <TableCell className="whitespace-normal">{s.app}</TableCell>
                <TableCell className="whitespace-normal">
                  {s.location}, {s.country} <span className="ns-mono text-xs">{s.ip}</span>
                </TableCell>
                <TableCell>
                  <StatusBadge tone={signInTone(s.status)}>
                    {s.status}
                    {s.errorCode ? ` (${s.errorCode})` : ""}
                  </StatusBadge>
                </TableCell>
                <TableCell>{s.caStatus === "failure" ? "Failure" : s.caStatus === "success" ? "Success" : "Not applied"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {open && <SignInDetail entry={open} />}
    </div>
  );
}

function SignInDetail({ entry }: { entry: CloudSignInEntry }) {
  return (
    <section aria-label="Sign-in details" className="space-y-3 rounded-md border p-3">
      <h3 className="text-sm font-semibold">Sign-in details</h3>
      <Facts
        rows={[
          ["Date", formatDateTime(entry.at)],
          ["User", entry.userPrincipalName],
          ["Application", entry.app],
          ["Client app", CLIENT_APP_LABEL[entry.clientApp]],
          ["IP address", <span className="ns-mono">{entry.ip}</span>],
          ["Location", `${entry.location}, ${entry.country}`],
          ["Status", entry.status],
          ["Error code", entry.errorCode ? `AADSTS${entry.errorCode}` : null],
          ["Failure reason", entry.failureReason || null],
        ]}
      />
      {entry.policies.length > 0 && (
        <ul className="divide-y rounded-md border text-sm">
          {entry.policies.map((p) => (
            <li key={p.name} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
              <span className="mr-auto">{p.name}</span>
              <span>{p.result}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
