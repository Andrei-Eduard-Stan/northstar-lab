import { useId, useMemo, useState, type FormEvent } from "react";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { complianceOf, managedComputers, profileStatuses, settingKey, type ProfileStatus } from "@/lab/endpoints";
import type { CompliancePolicy, ConfigProfile, ProfileSetting, ProfileVersion, RegType, StartType, World } from "@/lab/types";
import { COMPLIANCE_LABEL, COMPLIANCE_TONE, INTUNE, PROFILE_STATE_TONE, settingTarget, settingValueText, targetChoices, targetName } from "@/lib/endpoints-ui";
import { formAction, labAction } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

// ------------------------------------------------------------- compliance
export function CompliancePoliciesTab({ world, onOpenDevice }: { world: World; onOpenDevice: (id: string) => void }) {
  const devices = managedComputers(world);
  const counts = new Map<string, number>();
  const failing = devices.filter((c) => complianceOf(world, c).state !== "Compliant");
  for (const c of devices) {
    const s = complianceOf(world, c).state;
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,28rem)_1fr]">
      <div className="space-y-4">
        {world.endpoints.compliancePolicies.map((p) => (
          <PolicyEditor key={`${p.id}-${p.modified}`} policy={p} world={world} />
        ))}
      </div>
      <Section title="Device compliance">
        <div className="flex flex-wrap gap-2">
          {[...counts.entries()].map(([s, n]) => (
            <StatusBadge key={s} tone={COMPLIANCE_TONE[s as keyof typeof COMPLIANCE_TONE]}>
              {COMPLIANCE_LABEL[s as keyof typeof COMPLIANCE_LABEL]}: {n}
            </StatusBadge>
          ))}
        </div>
        <Table aria-label="Devices that aren't compliant" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Device</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Why</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {failing.map((c) => {
              const comp = complianceOf(world, c);
              return (
                <TableRow key={c.id}>
                  <TableCell>
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenDevice(c.id)}>
                      {c.cn}
                    </Button>
                  </TableCell>
                  <TableCell>
                    <StatusBadge tone={COMPLIANCE_TONE[comp.state]}>{COMPLIANCE_LABEL[comp.state]}</StatusBadge>
                  </TableCell>
                  <TableCell className="text-xs whitespace-normal">{comp.reasons.join("; ")}</TableCell>
                </TableRow>
              );
            })}
            {failing.length === 0 && (
              <TableRow>
                <TableCell colSpan={3}>Every managed device is compliant.</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Section>
    </div>
  );
}

function PolicyEditor({ policy, world }: { policy: CompliancePolicy; world: World }) {
  const id = useId();
  const [bitlocker, setBitlocker] = useState(policy.requireBitLocker);
  const [realtime, setRealtime] = useState(policy.requireRealtime);
  const [firewall, setFirewall] = useState(policy.requireFirewall);
  const [sigAge, setSigAge] = useState(String(policy.maxSignatureAgeDays ?? ""));
  const [minOs, setMinOs] = useState(policy.minOsBuild ?? "");
  const [grace, setGrace] = useState(String(policy.graceDays));
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const patch = { requireBitLocker: bitlocker, requireRealtime: realtime, requireFirewall: firewall, maxSignatureAgeDays: sigAge.trim() ? Number(sigAge) : null, minOsBuild: minOs.trim() || null, graceDays: Number(grace) };
    setError(formAction(() => engine.endpoints.updateCompliancePolicy(policy.id, patch, INTUNE), { message: `Saved '${policy.name}'`, command: "Update-MgDeviceManagementDeviceCompliancePolicy" }));
  };
  const check = (label: string, value: boolean, set: (v: boolean) => void, key: string) => (
    <div className="flex items-center gap-2">
      <Checkbox id={`${id}-${key}`} checked={value} onCheckedChange={(v) => set(v === true)} />
      <Label htmlFor={`${id}-${key}`} className="font-normal">
        {label}
      </Label>
    </div>
  );
  return (
    <form onSubmit={submit} aria-labelledby={`${id}-t`} className="space-y-3 rounded-md border p-3">
      <h3 id={`${id}-t`} className="text-sm font-semibold">
        {policy.name}
      </h3>
      <p className="text-xs">
        Assigned to {policy.assignments.filter((a) => !a.removedAt).map((a) => targetName(world, a.groupId)).join(", ")}. Last changed {formatDateTime(policy.modified)}.
      </p>
      <div className="space-y-2">
        {check("Require BitLocker", bitlocker, setBitlocker, "bl")}
        {check("Require Microsoft Defender real-time protection", realtime, setRealtime, "rtp")}
        {check("Require the firewall", firewall, setFirewall, "fw")}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-sig`}>Max security intelligence age (days)</Label>
          <Input id={`${id}-sig`} inputMode="numeric" value={sigAge} onChange={(e) => setSigAge(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-os`}>Minimum OS version</Label>
          <Input id={`${id}-os`} value={minOs} onChange={(e) => setMinOs(e.target.value)} spellCheck={false} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-g`}>Grace period (days)</Label>
          <Input id={`${id}-g`} inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} />
        </div>
      </div>
      {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm">
          Save policy
        </Button>
        <span className="text-xs">Devices are re-evaluated at their next check-in.</span>
      </div>
    </form>
  );
}

// ---------------------------------------------------------- configuration
function diff(prev: ProfileVersion | undefined, v: ProfileVersion): string[] {
  if (!prev) return v.settings.map((s) => `Set ${settingTarget(s)} to ${settingValueText(s)}`);
  const before = new Map(prev.settings.map((s) => [settingKey(s), s]));
  const after = new Map(v.settings.map((s) => [settingKey(s), s]));
  const out: string[] = [];
  for (const [k, s] of after) {
    const old = before.get(k);
    if (!old) out.push(`Added ${settingTarget(s)} = ${settingValueText(s)}`);
    else if (settingValueText(old) !== settingValueText(s)) out.push(`${settingTarget(s)}: ${settingValueText(old)} → ${settingValueText(s)}`);
  }
  for (const [k, s] of before) if (!after.has(k)) out.push(`Removed ${settingTarget(s)}`);
  return out.length ? out : ["No setting changes"];
}

export function ConfigurationTab({ world, selectedId, onSelect }: { world: World; selectedId: string | null; onSelect: (id: string) => void }) {
  const id = useId();
  const profiles = world.endpoints.profiles;
  const selected = profiles.find((p) => p.id === selectedId) ?? profiles[0];
  const statuses = useMemo(() => {
    const all = new Map<string, ProfileStatus[]>();
    for (const c of managedComputers(world)) for (const s of profileStatuses(world, c)) all.set(s.profile.id, [...(all.get(s.profile.id) ?? []), s]);
    return all;
  }, [world]);
  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside aria-labelledby={`${id}-list`} className="space-y-2 lg:w-80 lg:shrink-0">
        <h2 id={`${id}-list`} className="text-sm font-semibold">
          Configuration profiles
        </h2>
        <ul className="space-y-px">
          {profiles.map((p) => {
            const list = statuses.get(p.id) ?? [];
            const bad = list.filter((s) => s.state === "Conflict").length;
            const current = p.id === selected?.id;
            return (
              <li key={p.id}>
                <button
                  type="button"
                  aria-current={current ? "true" : undefined}
                  onClick={() => onSelect(p.id)}
                  className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring", current ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{p.name}</span>
                    <span className="block text-xs">
                      {p.type} · v{p.history[0].version} · {list.length} device{list.length === 1 ? "" : "s"}
                    </span>
                  </span>
                  {bad > 0 && <StatusBadge tone="danger">{bad} conflict{bad === 1 ? "" : "s"}</StatusBadge>}
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
      <div className="min-w-0 flex-1">{selected && <ProfileDetail key={`${selected.id}-${selected.history[0].version}`} world={world} profile={selected} statuses={statuses.get(selected.id) ?? []} />}</div>
    </div>
  );
}

const START_TYPES: StartType[] = ["Automatic", "Manual", "Disabled"];

function ProfileDetail({ world, profile, statuses }: { world: World; profile: ConfigProfile; statuses: ProfileStatus[] }) {
  const id = useId();
  const latest = profile.history[0];
  const [draft, setDraft] = useState<ProfileSetting[]>(latest.settings.map((s) => ({ ...s })));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const counts = new Map<string, number>();
  for (const s of statuses) counts.set(s.state, (counts.get(s.state) ?? 0) + 1);
  const update = (i: number, next: ProfileSetting) => setDraft((d) => d.map((s, j) => (j === i ? next : s)));
  const save = (event: FormEvent) => {
    event.preventDefault();
    setError(formAction(() => engine.endpoints.saveProfile(profile.id, draft, note, INTUNE), { message: `Saved a new version of '${profile.name}'`, command: "Update-MgDeviceManagementDeviceConfiguration" }));
  };
  return (
    <article aria-labelledby={`${id}-t`} className="space-y-5 rounded-lg border bg-card p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-t`} className="mr-auto text-lg font-semibold">
            {profile.name}
          </h2>
          {[...counts.entries()].map(([s, n]) => (
            <StatusBadge key={s} tone={PROFILE_STATE_TONE[s as ProfileStatus["state"]]}>
              {s}: {n}
            </StatusBadge>
          ))}
        </div>
        <p className="text-sm">
          {profile.type} · {profile.description}
        </p>
      </div>
      <form onSubmit={save} className="space-y-3">
        <Section title={`Settings (editing version ${latest.version})`}>
          <Table aria-label="Profile settings" className="text-sm">
            <TableHeader>
              <TableRow>
                <TableHead>Setting</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>
                  <span className="sr-only">Remove</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {draft.map((s, i) => (
                <TableRow key={settingKey(s)}>
                  <TableCell className="align-top whitespace-normal">
                    <span className="font-medium">{s.label}</span>
                    <span className="ns-mono block text-xs break-all">{settingTarget(s)}</span>
                  </TableCell>
                  <TableCell className="align-top">
                    {s.kind === "registry" ? (
                      <Input aria-label={`${s.label} value`} value={String(s.value)} inputMode={s.type === "DWord" ? "numeric" : undefined} onChange={(e) => update(i, { ...s, value: s.type === "DWord" ? (Number.isNaN(Number(e.target.value)) ? e.target.value : Number(e.target.value)) : e.target.value })} spellCheck={false} className="min-w-48" />
                    ) : s.kind === "service" ? (
                      <Select value={s.startType} onValueChange={(v) => update(i, { ...s, startType: v as StartType })}>
                        <SelectTrigger aria-label={`${s.label} startup type`} className="w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper">
                          {START_TYPES.map((t) => (
                            <SelectItem key={t} value={t}>
                              {t}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-sm">Deployed</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right align-top">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
                      Remove<span className="sr-only"> {s.label}</span>
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
        <AddSetting onAdd={(s) => setDraft((d) => [...d, s])} />
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-note`}>Change note</Label>
          <Textarea id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Why this change (ticket or change number)" />
        </div>
        {error && <p className="text-sm text-red-800 dark:text-red-300">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm">
            Save as version {latest.version + 1}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setDraft(latest.settings.map((s) => ({ ...s })))}>
            Discard changes
          </Button>
          <span className="text-xs">Devices apply a new version at their next check-in. A removed setting stays on devices until something sets it again.</span>
        </div>
      </form>
      <AssignmentsEditor world={world} profile={profile} />
      <Section title="Change history (from the Intune audit log)">
        <ol className="space-y-2">
          {profile.history.map((v, i) => (
            <li key={v.version} className="rounded-md border p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Version {v.version}</span>
                <span className="text-xs">
                  {formatDateTime(v.modified)} by <span className="ns-mono">{v.by}</span>
                </span>
                {i > 0 && (
                  <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={() => setDraft(v.settings.map((s) => ({ ...s })))}>
                    Load into editor
                  </Button>
                )}
              </div>
              {v.note && <p className="text-xs italic">{v.note}</p>}
              <ul className="list-disc pl-5 text-xs">
                {diff(profile.history[i + 1], v).map((d) => (
                  <li key={d} className="break-words">
                    {d}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </Section>
    </article>
  );
}

function AddSetting({ onAdd }: { onAdd: (s: ProfileSetting) => void }) {
  const id = useId();
  const [kind, setKind] = useState<"registry" | "service">("service");
  const [key, setKey] = useState("HKLM\\SOFTWARE\\Policies\\");
  const [name, setName] = useState("");
  const [type, setType] = useState<RegType>("DWord");
  const [value, setValue] = useState("");
  const [service, setService] = useState("Spooler");
  const [startType, setStartType] = useState<StartType>("Automatic");
  const add = () => {
    if (kind === "service") onAdd({ kind, id: `svc-${service.toLowerCase()}`, label: `${service} startup type`, service: service.trim(), startType });
    else onAdd({ kind, id: `reg-${name.toLowerCase()}`, label: name.trim() || "Registry value", key: key.trim(), name: name.trim(), type, value: type === "DWord" ? Number(value) : value });
  };
  return (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-semibold">Add a setting</legend>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-k`}>Kind</Label>
          <Select value={kind} onValueChange={(v) => setKind(v as "registry" | "service")}>
            <SelectTrigger id={`${id}-k`} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="service">Service startup type</SelectItem>
              <SelectItem value="registry">Registry value</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {kind === "service" ? (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-svc`}>Service name</Label>
              <Input id={`${id}-svc`} value={service} onChange={(e) => setService(e.target.value)} className="w-40" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-st`}>Startup type</Label>
              <Select value={startType} onValueChange={(v) => setStartType(v as StartType)}>
                <SelectTrigger id={`${id}-st`} className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {START_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        ) : (
          <>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-key`}>Key</Label>
              <Input id={`${id}-key`} value={key} onChange={(e) => setKey(e.target.value)} className="w-72 max-w-full" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-n`}>Value name</Label>
              <Input id={`${id}-n`} value={name} onChange={(e) => setName(e.target.value)} className="w-40" spellCheck={false} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-t`}>Type</Label>
              <Select value={type} onValueChange={(v) => setType(v as RegType)}>
                <SelectTrigger id={`${id}-t`} className="w-28">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="DWord">DWORD</SelectItem>
                  <SelectItem value="String">String</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-v`}>Data</Label>
              <Input id={`${id}-v`} value={value} onChange={(e) => setValue(e.target.value)} className="w-48" spellCheck={false} />
            </div>
          </>
        )}
        <Button type="button" size="sm" variant="outline" onClick={add}>
          Add to draft
        </Button>
      </div>
    </fieldset>
  );
}

function AssignmentsEditor({ world, profile }: { world: World; profile: ConfigProfile }) {
  const id = useId();
  const live = profile.assignments.filter((a) => !a.removedAt);
  const choices = targetChoices(world);
  const [target, setTarget] = useState(choices[0]?.id ?? "");
  const [intent, setIntent] = useState<"include" | "exclude">("include");
  const apply = (next: { groupId: string; intent: "include" | "exclude" }[], message: string) =>
    labAction(() => engine.endpoints.setProfileAssignments(profile.id, next, INTUNE), { message, command: "Update-MgDeviceManagementDeviceConfigurationAssignment" });
  const current = live.map((a) => ({ groupId: a.groupId, intent: a.intent === "exclude" ? ("exclude" as const) : ("include" as const) }));
  return (
    <Section title="Assignments">
      <ul className="divide-y rounded-md border text-sm">
        {live.map((a) => (
          <li key={`${a.groupId}-${a.intent}`} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
            <StatusBadge tone={a.intent === "exclude" ? "warning" : "info"}>{a.intent === "exclude" ? "Excluded" : "Included"}</StatusBadge>
            <span className="mr-auto">{targetName(world, a.groupId)}</span>
            <span className="text-xs">since {formatDateTime(a.assignedAt)}</span>
            <Button size="sm" variant="ghost" onClick={() => apply(current.filter((x) => !(x.groupId === a.groupId && x.intent === (a.intent === "exclude" ? "exclude" : "include"))), `Removed ${targetName(world, a.groupId)} from '${profile.name}'`)}>
              Remove<span className="sr-only"> {targetName(world, a.groupId)}</span>
            </Button>
          </li>
        ))}
        {live.length === 0 && <li className="px-3 py-1.5">Not assigned.</li>}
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
          <Label htmlFor={`${id}-i`}>As</Label>
          <Select value={intent} onValueChange={(v) => setIntent(v as "include" | "exclude")}>
            <SelectTrigger id={`${id}-i`} className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="include">Include</SelectItem>
              <SelectItem value="exclude">Exclude</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" variant="outline" disabled={!target} onClick={() => apply([...current.filter((x) => x.groupId !== target), { groupId: target, intent }], `Assigned '${profile.name}' to ${targetName(world, target)}`)}>
          Add assignment
        </Button>
      </div>
    </Section>
  );
}
