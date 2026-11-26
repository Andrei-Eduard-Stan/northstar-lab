import { useId, useMemo, useState, type ReactNode } from "react";
import { MousePointerClickIcon } from "lucide-react";
import { AccessMap, ShareAccessTable } from "@/components/directory/access-map";
import { ObjectActionsMenu, ObjectIcon, type ObjectAction } from "@/components/directory/object-table";
import { EmptyState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { evaluateSignIn, levelRank, rightToLevel } from "@/lab/access";
import { accountState, directGroups, dnOf, getObject, groupMembers, RID, transitiveGroups } from "@/lab/directory";
import type { AuditEntry, ComputerObject, DirectoryObject, GroupObject, UserObject, World } from "@/lab/types";
import { buildAccessGraph } from "@/lib/access-graph";
import { labAction } from "@/lib/lab-actions";
import { testShareAccess, testSignIn } from "@/lib/lab-checks";
import { formatDateTime, formatRelative, plural } from "@/lib/lab-format";
import { objectName, objectStatuses, objectTypeLabel } from "@/lib/object-status";
import { ACCESS_TONE, OUTCOME_TONE } from "@/lib/tone";
import { useUiStore } from "@/lib/store";
import { engine } from "@/state/lab";

const UI = { source: "Directory UI" } as const;

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Properties({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value === "" || value === null || value === undefined ? "Not set" : value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ObjectLink({ world, id, fallback }: { world: World; id: string | undefined; fallback?: string }) {
  const select = useUiStore((s) => s.showInDirectory);
  const obj = id ? getObject(world, id) : undefined;
  if (!obj) return <>{fallback ?? "Not set"}</>;
  return (
    <button type="button" onClick={() => select(obj.id, obj.parentId)} className="rounded text-left text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
      {objectName(obj)}
    </button>
  );
}

function objectAudit(world: World, obj: DirectoryObject): AuditEntry[] {
  const sam = obj.sam.toLowerCase();
  const cn = obj.cn.toLowerCase();
  return world.audit
    .filter((e) => e.targetId === obj.id || e.target.toLowerCase() === sam || e.target.toLowerCase().startsWith(`cn=${cn},`) || e.data?.userId === obj.id)
    .slice(-30)
    .reverse();
}

function ActivityList({ world, obj, nowMs }: { world: World; obj: DirectoryObject; nowMs: number }) {
  const entries = objectAudit(world, obj);
  if (entries.length === 0) return <p className="text-sm text-muted-foreground">No recorded activity for this object.</p>;
  return (
    <ol className="divide-y rounded-md border">
      {entries.map((e) => (
        <li key={e.seq} className="space-y-1 px-3 py-2 text-sm">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="ns-mono text-xs font-medium">{e.operation}</span>
            <StatusBadge tone={OUTCOME_TONE[e.outcome]}>{e.outcome}</StatusBadge>
            <span className="text-xs">
              {e.actor} · {e.source} · <time dateTime={e.at}>{formatRelative(e.at, nowMs)}</time>
            </span>
          </div>
          <p className="break-words">{e.message}</p>
          {e.changes && e.changes.length > 0 && (
            <ul className="space-y-0.5 text-xs">
              {e.changes.map((c) => (
                <li key={c.attribute} className="break-words">
                  <span className="font-medium">{c.attribute}</span>: {c.before || "(empty)"} → {c.after || "(empty)"}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

function Header({ world, obj, nowMs, actions }: { world: World; obj: DirectoryObject; nowMs: number; actions: ObjectAction[] }) {
  const statuses = objectStatuses(world, obj, nowMs);
  const primary = actions.filter((a) => a.primary);
  const more = actions.filter((a) => !a.primary);
  return (
    <div className="space-y-3 border-b p-4">
      <div className="flex items-start gap-3">
        <ObjectIcon obj={obj} className="mt-1 size-5" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <h2 className="text-lg leading-6 font-semibold break-words">{objectName(obj)}</h2>
          <p className="text-sm">
            <span className="ns-mono">{obj.kind === "computer" ? obj.dnsHostName : obj.sam}</span> · {objectTypeLabel(obj)}
          </p>
          <p className="ns-mono text-xs break-all text-muted-foreground">{dnOf(world, obj.id)}</p>
        </div>
      </div>
      {(statuses.length > 0 || (obj.kind !== "computer" && obj.adminCount)) && (
        <div className="flex flex-wrap gap-1">
          {statuses.map((s) => (
            <StatusBadge key={s.label} tone={s.tone}>
              {s.label}
            </StatusBadge>
          ))}
          {obj.kind !== "computer" && obj.adminCount && <StatusBadge tone="info">Protected (admin)</StatusBadge>}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {primary.map((a) => (
          <Button key={a.id} size="sm" variant="outline" onClick={a.run}>
            {a.label}
          </Button>
        ))}
        {more.length > 0 && <ObjectActionsMenu actions={more} label={`More actions for ${objectName(obj)}`} triggerLabel="More" />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ users

function UserGroups({ world, user, onAddToGroup }: { world: World; user: UserObject; onAddToGroup: () => void }) {
  const direct = directGroups(world, user.id);
  const nested = transitiveGroups(world, user.id).filter((gp) => gp.path.length > 1 || gp.viaPrimary);
  return (
    <div className="space-y-5">
      <Section
        title={`Direct membership (${direct.length})`}
        action={
          <Button size="sm" variant="outline" onClick={onAddToGroup}>
            Add to group
          </Button>
        }
      >
        {direct.length === 0 ? (
          <p className="text-sm text-muted-foreground">Only the primary group.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {direct.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1">
                  <ObjectLink world={world} id={g.id} />
                  <span className="block text-xs">{objectTypeLabel(g)}</span>
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7"
                  onClick={() =>
                    labAction(() => engine.removeGroupMembers(g.id, [user.id], UI), {
                      message: `Removed ${user.sam} from ${g.sam}.`,
                      command: `Remove-ADGroupMember -Identity ${g.sam} -Members ${user.sam} -Confirm:$false`,
                    })
                  }
                >
                  Remove<span className="sr-only"> from {g.sam}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={`Through nesting and primary group (${nested.length})`}>
        {nested.length === 0 ? (
          <p className="text-sm text-muted-foreground">None.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {nested.map((gp) => (
              <li key={gp.group.id} className="px-3 py-1.5 text-sm">
                <ObjectLink world={world} id={gp.group.id} />
                <span className="block text-xs break-words">
                  {gp.viaPrimary && gp.path.length === 1 ? "Primary group" : `Via ${gp.path.slice(0, -1).map((id) => world.groups[id]?.sam ?? id).join(" → ")}${gp.viaPrimary ? " (primary group)" : ""}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function UserSignIn({ world, user, nowMs }: { world: World; user: UserObject; nowMs: number }) {
  const evaluation = evaluateSignIn(world, user.id, nowMs);
  const ok = evaluation.result === "Success";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={ok ? "success" : "danger"}>{ok ? "Sign-in would succeed" : "Sign-in would fail"}</StatusBadge>
        {!ok && <span className="ns-mono text-xs">{evaluation.status}</span>}
        <span className="min-w-0 break-words">{evaluation.reason}</span>
      </div>
      <ul className="divide-y rounded-md border">
        {evaluation.checks.map((c) => (
          <li key={c.name} className="flex flex-wrap items-start gap-2 px-3 py-1.5 text-sm">
            <StatusBadge tone={c.passed ? "success" : "danger"}>{c.passed ? "Pass" : "Fail"}</StatusBadge>
            <span className="min-w-0 flex-1">
              <span className="font-medium">{c.name}</span>
              <span className="block text-xs break-words">{c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      <Button size="sm" variant="outline" onClick={() => testSignIn(user)}>
        Run sign-in test
      </Button>
    </div>
  );
}

function UserProperties({ world, user, nowMs }: { world: World; user: UserObject; nowMs: number }) {
  const state = accountState(world, user, nowMs);
  return (
    <Properties
      rows={[
        ["Display name", user.displayName ?? ""],
        ["First name", user.givenName ?? ""],
        ["Last name", user.surname ?? ""],
        ["Account name", <span className="ns-mono">{user.sam}</span>],
        ["Sign-in name", <span className="ns-mono break-all">{user.upn}</span>],
        ["Email", user.mail ?? ""],
        ["Job title", user.title ?? ""],
        ["Department", user.department ?? ""],
        ["Office", user.office ?? ""],
        ["Office phone", user.phone ?? ""],
        ["Employee ID", user.employeeId ?? ""],
        ["Manager", <ObjectLink world={world} id={user.managerId} />],
        ["Description", user.description ?? ""],
        ["Password last set", user.pwdLastSet ? formatDateTime(user.pwdLastSet) : "Must change at next logon"],
        ["Password expires", user.passwordNeverExpires ? "Never (policy exempt)" : state.passwordExpiresAt ? formatDateTime(state.passwordExpiresAt) : "At next logon"],
        ["Account expires", user.accountExpires ? formatDateTime(user.accountExpires) : "Never"],
        ["Last logon", formatDateTime(user.lastLogon)],
        ["Logon count", user.logonCount.toLocaleString("en-GB")],
        ["Bad password count", String(user.badPwdCount)],
        ["Locked out at", user.lockoutTime ? formatDateTime(user.lockoutTime) : "Not locked"],
        ["SID", <span className="ns-mono text-xs break-all">{user.sid}</span>],
        ["Object GUID", <span className="ns-mono text-xs break-all">{user.id}</span>],
        ["Created", formatDateTime(user.created)],
        ["Modified", formatDateTime(user.modified)],
      ]}
    />
  );
}

function UserInspector({ world, user, nowMs, onAddToGroup, tab, onTab }: { world: World; user: UserObject; nowMs: number; onAddToGroup: () => void; tab: string; onTab: (tab: string) => void }) {
  const graph = useMemo(() => buildAccessGraph(world, user.id, nowMs), [world, user.id, nowMs]);
  const tableHeading = useId();
  return (
    <Tabs value={tab} onValueChange={onTab} className="gap-4 p-4">
      <TabsList className="h-auto flex-wrap">
        <TabsTrigger value="access">Access</TabsTrigger>
        <TabsTrigger value="groups">Groups</TabsTrigger>
        <TabsTrigger value="signin">Sign-in</TabsTrigger>
        <TabsTrigger value="properties">Properties</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="access" className="space-y-4">
        {graph && <AccessMap graph={graph} subject={user.sam} />}
        <div className="space-y-2">
          <h3 id={tableHeading} className="text-sm font-semibold">
            Effective share access
          </h3>
          {graph && <ShareAccessTable graph={graph} labelledBy={tableHeading} onTest={(row) => testShareAccess(user, row.shareId, row.unc)} />}
        </div>
      </TabsContent>
      <TabsContent value="groups">
        <UserGroups world={world} user={user} onAddToGroup={onAddToGroup} />
      </TabsContent>
      <TabsContent value="signin">
        <UserSignIn world={world} user={user} nowMs={nowMs} />
      </TabsContent>
      <TabsContent value="properties">
        <UserProperties world={world} user={user} nowMs={nowMs} />
      </TabsContent>
      <TabsContent value="activity">
        <ActivityList world={world} obj={user} nowMs={nowMs} />
      </TabsContent>
    </Tabs>
  );
}

// ----------------------------------------------------------------- groups

function groupGrants(world: World, group: GroupObject) {
  const via = new Map<string, string[]>([[group.id, []]]);
  for (const gp of transitiveGroups(world, group.id)) via.set(gp.group.id, gp.path.map((id) => world.groups[id]?.sam ?? id));
  const rows: { key: string; share: string; layer: string; rights: string; type: string; path: string[]; level: ReturnType<typeof rightToLevel> }[] = [];
  for (const share of Object.values(world.shares).sort((a, b) => a.name.localeCompare(b.name))) {
    for (const [layer, acl] of [
      ["Share", share.shareAcl],
      ["NTFS", share.ntfsAcl],
    ] as const) {
      acl.forEach((ace, i) => {
        if (ace.principal.kind !== "object") return;
        const path = via.get(ace.principal.id);
        if (!path) return;
        rows.push({ key: `${share.id}-${layer}-${i}`, share: `\\\\${world.computers[share.serverId]?.cn ?? "?"}\\${share.name}`, layer, rights: ace.rights, type: ace.type, path, level: rightToLevel(ace.rights) });
      });
    }
  }
  return rows.sort((a, b) => a.share.localeCompare(b.share) || levelRank(b.level) - levelRank(a.level));
}

function GroupInspector({ world, group, nowMs, onAddMembers, tab, onTab }: { world: World; group: GroupObject; nowMs: number; onAddMembers: () => void; tab: string; onTab: (tab: string) => void }) {
  const isDomainUsers = group.rid === RID.domainUsers;
  const members = isDomainUsers ? groupMembers(world, group.id, false) : group.memberIds.map((id) => getObject(world, id)).filter((o): o is DirectoryObject => Boolean(o));
  const shown = members.slice(0, 150);
  const parents = transitiveGroups(world, group.id);
  const grants = groupGrants(world, group);
  return (
    <Tabs value={tab} onValueChange={onTab} className="gap-4 p-4">
      <TabsList className="h-auto flex-wrap">
        <TabsTrigger value="members">Members</TabsTrigger>
        <TabsTrigger value="memberof">Member of</TabsTrigger>
        <TabsTrigger value="access">Access</TabsTrigger>
        <TabsTrigger value="properties">Properties</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="members">
        <Section
          title={`${isDomainUsers ? "Members (primary group of every user)" : "Direct members"} (${members.length})`}
          action={
            <Button size="sm" variant="outline" onClick={onAddMembers}>
              Add members
            </Button>
          }
        >
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground">This group has no members.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {shown.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
                  <ObjectIcon obj={m} />
                  <span className="min-w-0 flex-1">
                    <ObjectLink world={world} id={m.id} />
                    <span className="block text-xs">
                      <span className="ns-mono">{m.sam}</span> · {objectTypeLabel(m)}
                    </span>
                  </span>
                  {!isDomainUsers && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7"
                      onClick={() =>
                        labAction(() => engine.removeGroupMembers(group.id, [m.id], UI), {
                          message: `Removed ${m.sam} from ${group.sam}.`,
                          command: `Remove-ADGroupMember -Identity ${group.sam} -Members ${m.sam} -Confirm:$false`,
                        })
                      }
                    >
                      Remove<span className="sr-only"> {m.sam}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {members.length > shown.length && <p className="text-xs">{plural(members.length - shown.length, "more member")} not listed; use Get-ADGroupMember in the console.</p>}
        </Section>
      </TabsContent>
      <TabsContent value="memberof">
        <Section title={`Member of (${parents.length})`}>
          {parents.length === 0 ? (
            <p className="text-sm text-muted-foreground">Not nested in any group.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {parents.map((gp) => (
                <li key={gp.group.id} className="px-3 py-1.5 text-sm">
                  <ObjectLink world={world} id={gp.group.id} />
                  <span className="block text-xs">{gp.path.length > 1 ? `Via ${gp.path.slice(0, -1).map((id) => world.groups[id]?.sam ?? id).join(" → ")}` : "Direct"}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </TabsContent>
      <TabsContent value="access">
        <Section title="Share and NTFS permissions">
          {grants.length === 0 ? (
            <p className="text-sm text-muted-foreground">This group isn't used in any share or folder permission.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {grants.map((g) => (
                <li key={g.key} className="flex flex-wrap items-start gap-2 px-3 py-1.5 text-sm">
                  <StatusBadge tone={g.type === "Deny" ? "danger" : ACCESS_TONE[g.level]}>{g.type === "Deny" ? `Deny ${g.rights}` : g.rights}</StatusBadge>
                  <span className="min-w-0 flex-1">
                    <span className="ns-mono text-xs break-all">{g.share}</span> · {g.layer}
                    <span className="block text-xs">{g.path.length ? `Through ${g.path.join(" → ")}` : "Granted to this group directly"}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </TabsContent>
      <TabsContent value="properties">
        <Properties
          rows={[
            ["Name", group.cn],
            ["Account name", <span className="ns-mono">{group.sam}</span>],
            ["Scope", group.scope === "DomainLocal" ? "Domain local" : group.scope],
            ["Type", group.category],
            ["Description", group.description ?? ""],
            ["Email", group.mail ?? ""],
            ["Managed by", <ObjectLink world={world} id={group.managedById} />],
            ["SID", <span className="ns-mono text-xs break-all">{group.sid}</span>],
            ["Object GUID", <span className="ns-mono text-xs break-all">{group.id}</span>],
            ["Created", formatDateTime(group.created)],
            ["Modified", formatDateTime(group.modified)],
          ]}
        />
      </TabsContent>
      <TabsContent value="activity">
        <ActivityList world={world} obj={group} nowMs={nowMs} />
      </TabsContent>
    </Tabs>
  );
}

function ComputerInspector({ world, computer, nowMs, tab, onTab }: { world: World; computer: ComputerObject; nowMs: number; tab: string; onTab: (tab: string) => void }) {
  const groups = directGroups(world, computer.id);
  return (
    <Tabs value={tab} onValueChange={onTab} className="gap-4 p-4">
      <TabsList className="h-auto flex-wrap">
        <TabsTrigger value="properties">Properties</TabsTrigger>
        <TabsTrigger value="memberof">Member of</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="properties">
        <Properties
          rows={[
            ["Name", computer.cn],
            ["DNS name", <span className="ns-mono break-all">{computer.dnsHostName}</span>],
            ["Role", objectTypeLabel(computer)],
            ["Operating system", `${computer.os} (${computer.osVersion})`],
            ["Location", computer.location ?? ""],
            ["Managed by", <ObjectLink world={world} id={computer.managedById} />],
            ["Description", computer.description ?? ""],
            ["Last logon", formatDateTime(computer.lastLogon)],
            ["SID", <span className="ns-mono text-xs break-all">{computer.sid}</span>],
            ["Created", formatDateTime(computer.created)],
          ]}
        />
      </TabsContent>
      <TabsContent value="memberof">
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">Only the primary group (Domain Computers).</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {groups.map((g) => (
              <li key={g.id} className="px-3 py-1.5 text-sm">
                <ObjectLink world={world} id={g.id} />
              </li>
            ))}
          </ul>
        )}
      </TabsContent>
      <TabsContent value="activity">
        <ActivityList world={world} obj={computer} nowMs={nowMs} />
      </TabsContent>
    </Tabs>
  );
}

export function ObjectInspector({
  world,
  obj,
  nowMs,
  actions,
  onAddToGroup,
  onAddMembers,
  onShowDomain,
}: {
  world: World;
  obj: DirectoryObject | undefined;
  nowMs: number;
  actions: ObjectAction[];
  onAddToGroup: () => void;
  onAddMembers: () => void;
  onShowDomain: () => void;
}) {
  const [tabs, setTabs] = useState({ user: "access", group: "members", computer: "properties" });
  if (!obj) {
    return (
      <EmptyState
        icon={MousePointerClickIcon}
        title="No object selected"
        action={
          <Button variant="outline" size="sm" onClick={onShowDomain}>
            Show the whole domain
          </Button>
        }
      />
    );
  }
  return (
    <article aria-label={`${objectName(obj)} details`}>
      <Header world={world} obj={obj} nowMs={nowMs} actions={actions} />
      {obj.kind === "user" && <UserInspector world={world} user={obj} nowMs={nowMs} onAddToGroup={onAddToGroup} tab={tabs.user} onTab={(tab) => setTabs((t) => ({ ...t, user: tab }))} />}
      {obj.kind === "group" && <GroupInspector world={world} group={obj} nowMs={nowMs} onAddMembers={onAddMembers} tab={tabs.group} onTab={(tab) => setTabs((t) => ({ ...t, group: tab }))} />}
      {obj.kind === "computer" && <ComputerInspector world={world} computer={obj} nowMs={nowMs} tab={tabs.computer} onTab={(tab) => setTabs((t) => ({ ...t, computer: tab }))} />}
    </article>
  );
}
