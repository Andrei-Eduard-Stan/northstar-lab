import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { SearchXIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { ContainerPicker, ContainerTree } from "@/components/directory/container-tree";
import { EditUserDialog, MoveObjectDialog, NewGroupDialog, NewUserDialog, PickObjectsDialog, ResetPasswordDialog } from "@/components/directory/directory-dialogs";
import { ObjectInspector } from "@/components/directory/object-inspector";
import { ObjectTable, type ObjectAction, type SortKey, type SortState } from "@/components/directory/object-table";
import { APP_SHORTCUTS, useAppShortcut, useShortcutScope } from "@/components/shortcut-provider";
import { Splitter } from "@/components/splitter";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/hooks/use-confirm";
import { accountState, directGroups, getObject, objectsInContainer, primaryGroupOf } from "@/lab/directory";
import type { DirectoryObject, World } from "@/lab/types";
import { containerOptions, psIdentity, psNoun } from "@/lib/directory-ui";
import { formAction, labAction } from "@/lib/lab-actions";
import { runInConsole, testSignIn } from "@/lib/lab-checks";
import { plural } from "@/lib/lab-format";
import { objectDetail, objectName, objectStatuses, objectTypeLabel } from "@/lib/object-status";
import { useUiStore } from "@/lib/store";
import { engine, useWorld } from "@/state/lab";

const UI = { source: "Directory UI" } as const;
const PAGE_SIZE = 50;

type TypeFilter = "all" | "user" | "group" | "computer";
type StatusFilter = "all" | "enabled" | "disabled" | "locked" | "expired";
type DialogState =
  | { kind: "newUser" }
  | { kind: "newGroup" }
  | { kind: "editUser"; id: string }
  | { kind: "resetPassword"; id: string }
  | { kind: "addToGroup"; id: string }
  | { kind: "addMembers"; id: string }
  | { kind: "move"; id: string }
  | null;

function matchesStatus(world: World, obj: DirectoryObject, status: StatusFilter, nowMs: number): boolean {
  if (status === "all") return true;
  if (obj.kind === "group") return false;
  if (status === "enabled") return obj.enabled;
  if (status === "disabled") return !obj.enabled;
  if (obj.kind !== "user") return false;
  const state = accountState(world, obj, nowMs);
  return status === "locked" ? state.lockedOut : state.passwordExpired || state.accountExpired;
}

function sortValue(world: World, obj: DirectoryObject, key: SortKey, nowMs: number): string {
  if (key === "name") return objectName(obj).toLowerCase();
  if (key === "sam") return obj.sam.toLowerCase();
  if (key === "type") return objectTypeLabel(obj);
  if (key === "detail") return objectDetail(obj).toLowerCase();
  return objectStatuses(world, obj, nowMs).map((s) => s.label).join(",");
}

export function HomePage() {
  const world = useWorld();
  const { containerId, objectId } = useUiStore((s) => s.directory);
  const selectContainer = useUiStore((s) => s.selectContainer);
  const selectObject = useUiStore((s) => s.selectObject);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<TypeFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [subtree, setSubtree] = useState(true);
  const [sort, setSort] = useState<SortState>({ key: "name", dir: "asc" });
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [inspectorWidth, setInspectorWidth] = useState(600);
  const searchRef = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const navigate = useNavigate();
  const scope = useShortcutScope("directory");
  const nowMs = Math.floor(engine.now() / 60_000) * 60_000;

  const container = world.containers[containerId] ?? world.containers.domain;
  const containerPath = useMemo(() => containerOptions(world).find((o) => o.id === container.id)?.path ?? container.name, [world, container.id, container.name]);

  const objects = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = objectsInContainer(world, container.id, subtree).filter((obj) => {
      if (type !== "all" && obj.kind !== type) return false;
      if (!matchesStatus(world, obj, status, nowMs)) return false;
      if (!q) return true;
      const fields = [objectName(obj), obj.sam, obj.cn, objectDetail(obj)];
      if (obj.kind === "user") fields.push(obj.upn, obj.mail ?? "", obj.employeeId ?? "", obj.office ?? "");
      return fields.some((f) => f.toLowerCase().includes(q));
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => dir * sortValue(world, a, sort.key, nowMs).localeCompare(sortValue(world, b, sort.key, nowMs)) || objectName(a).localeCompare(objectName(b)));
  }, [world, container.id, subtree, type, status, query, sort, nowMs]);

  const pageCount = Math.max(1, Math.ceil(objects.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageItems = objects.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const selected = objectId ? getObject(world, objectId) : undefined;

  // Keep a selection: the first object when nothing (or a deleted object) is selected.
  useEffect(() => {
    if (objectId && getObject(world, objectId)) return;
    const first = objects[0]?.id ?? null;
    if (first !== objectId) selectObject(first);
  }, [world, objectId, objects, selectObject]);

  // Keep the selected object's page in view (selection from a ticket, a link, j/k, or a re-sort).
  useEffect(() => {
    if (!objectId) return;
    const index = objects.findIndex((o) => o.id === objectId);
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
  }, [objectId, objects]);

  const moveSelection = (delta: number) => {
    if (objects.length === 0) return;
    const index = objects.findIndex((o) => o.id === objectId);
    const next = objects[Math.max(0, Math.min(objects.length - 1, index < 0 ? 0 : index + delta))];
    selectObject(next.id);
    setPage(Math.floor(objects.indexOf(next) / PAGE_SIZE));
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-object-id="${next.id}"]`)?.focus());
  };
  useAppShortcut(APP_SHORTCUTS.nextItem, () => moveSelection(1), { scope, description: "Next object" });
  useAppShortcut(APP_SHORTCUTS.previousItem, () => moveSelection(-1), { scope, description: "Previous object" });
  useAppShortcut(APP_SHORTCUTS.focusSearch, () => searchRef.current?.focus(), { scope, description: "Search the directory" });
  useAppShortcut(APP_SHORTCUTS.newItem, () => setDialog({ kind: "newUser" }), { scope, description: "New user" });

  const resetPage = () => setPage(0);

  const remove = async (obj: DirectoryObject) => {
    const ok = await confirm({
      title: `Delete ${objectName(obj)}?`,
      description: `${obj.sam} is removed from the directory and from every group it belongs to. Restore a snapshot or reset the lab to get it back.`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    labAction(() => engine.deleteObject(obj.id, UI), { message: `Deleted ${obj.sam}.`, command: `Remove-${psNoun(obj)} -Identity ${psIdentity(obj)} -Confirm:$false` });
  };

  const setEnabled = (obj: DirectoryObject, enabled: boolean) => {
    const verb = enabled ? "Enable" : "Disable";
    labAction(() => engine.setAccountEnabled(obj.id, enabled, UI), {
      message: `${enabled ? "Enabled" : "Disabled"} ${obj.sam}.`,
      command: `${verb}-ADAccount -Identity ${psIdentity(obj)}`,
    });
  };

  const actionsFor = (obj: DirectoryObject): ObjectAction[] => {
    const actions: ObjectAction[] = [];
    if (obj.kind === "user") {
      const state = accountState(world, obj, nowMs);
      actions.push({ id: "edit", label: "Edit properties", primary: true, run: () => setDialog({ kind: "editUser", id: obj.id }) });
      actions.push({ id: "reset", label: "Reset password", primary: true, run: () => setDialog({ kind: "resetPassword", id: obj.id }) });
      if (state.lockedOut) {
        actions.push({
          id: "unlock",
          label: "Unlock account",
          primary: true,
          run: () => labAction(() => engine.unlockAccount(obj.id, UI), { message: `Unlocked ${obj.sam}.`, command: `Unlock-ADAccount -Identity ${obj.sam}` }),
        });
      }
      actions.push({ id: "toggle", label: obj.enabled ? "Disable account" : "Enable account", primary: true, run: () => setEnabled(obj, !obj.enabled) });
      actions.push({ id: "addToGroup", label: "Add to group", run: () => setDialog({ kind: "addToGroup", id: obj.id }) });
      actions.push({ id: "signin", label: "Test sign-in", run: () => testSignIn(obj) });
      actions.push({ id: "move", label: "Move", run: () => setDialog({ kind: "move", id: obj.id }) });
      actions.push({ id: "console", label: "Show in console", run: () => runInConsole(`Get-ADUser -Identity ${obj.sam} -Properties *`) });
    } else if (obj.kind === "group") {
      actions.push({ id: "addMembers", label: "Add members", primary: true, run: () => setDialog({ kind: "addMembers", id: obj.id }) });
      actions.push({ id: "move", label: "Move", run: () => setDialog({ kind: "move", id: obj.id }) });
      actions.push({ id: "console", label: "Show members in console", run: () => runInConsole(`Get-ADGroupMember -Identity ${psIdentity(obj)}`) });
    } else {
      actions.push({
        id: "infra",
        label: "Open in Infrastructure",
        primary: true,
        run: () => {
          useUiStore.getState().showInInfrastructure(obj.id);
          navigate("/infrastructure");
        },
      });
      actions.push({ id: "toggle", label: obj.enabled ? "Disable computer" : "Enable computer", primary: true, run: () => setEnabled(obj, !obj.enabled) });
      actions.push({ id: "move", label: "Move", run: () => setDialog({ kind: "move", id: obj.id }) });
      actions.push({ id: "console", label: "Show in console", run: () => runInConsole(`Get-ADComputer -Identity ${psIdentity(obj)} -Properties *`) });
    }
    actions.push({ id: "delete", label: "Delete", destructive: true, run: () => void remove(obj) });
    return actions;
  };

  const dialogObject = dialog && "id" in dialog ? getObject(world, dialog.id) : undefined;
  const closeDialog = (open: boolean) => {
    if (!open) setDialog(null);
  };
  const filtersActive = query.trim() !== "" || type !== "all" || status !== "all";

  return (
    <div {...scope.bindings} className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <aside aria-labelledby="containers-title" className="border-b p-3 lg:w-64 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
        <h2 id="containers-title" className="mb-2 px-1 text-sm font-semibold">
          Containers
        </h2>
        <div className="lg:hidden">
          <Label htmlFor="container-picker" className="sr-only">
            Container
          </Label>
          <ContainerPicker
            id="container-picker"
            world={world}
            selectedId={container.id}
            onSelect={(id) => {
              selectContainer(id);
              resetPage();
            }}
          />
        </div>
        <div className="hidden lg:block">
          <ContainerTree
            world={world}
            selectedId={container.id}
            labelledBy="containers-title"
            onSelect={(id) => {
              selectContainer(id);
              resetPage();
            }}
          />
        </div>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:overflow-y-auto xl:flex-row xl:overflow-hidden">
        <section aria-labelledby="directory-title" className="flex min-w-0 flex-1 flex-col xl:overflow-y-auto">
          <div className="space-y-3 border-b p-3 md:p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h1 id="directory-title" className="mr-auto text-xl font-semibold">
                Directory
              </h1>
              <Button size="sm" onClick={() => setDialog({ kind: "newUser" })}>
                <UserPlusIcon aria-hidden="true" />
                New user
                <Kbd className="bg-primary-foreground/20 text-primary-foreground">N</Kbd>
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "newGroup" })}>
                <UsersIcon aria-hidden="true" />
                New group
              </Button>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="grid min-w-[12rem] flex-1 gap-1.5">
                <Label htmlFor="directory-search">
                  Search <Kbd>/</Kbd>
                </Label>
                <Input
                  ref={searchRef}
                  id="directory-search"
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    resetPage();
                  }}
                  placeholder="Name, account, title, department"
                  autoComplete="off"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="directory-type">Type</Label>
                <Select
                  value={type}
                  onValueChange={(v) => {
                    setType(v as TypeFilter);
                    resetPage();
                  }}
                >
                  <SelectTrigger id="directory-type" className="w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All types</SelectItem>
                    <SelectItem value="user">Users</SelectItem>
                    <SelectItem value="group">Groups</SelectItem>
                    <SelectItem value="computer">Computers</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="directory-status">Status</Label>
                <Select
                  value={status}
                  onValueChange={(v) => {
                    setStatus(v as StatusFilter);
                    resetPage();
                  }}
                >
                  <SelectTrigger id="directory-status" className="w-44">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Any status</SelectItem>
                    <SelectItem value="enabled">Enabled</SelectItem>
                    <SelectItem value="disabled">Disabled</SelectItem>
                    <SelectItem value="locked">Locked out</SelectItem>
                    <SelectItem value="expired">Password or account expired</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex h-9 items-center gap-2">
                <Checkbox
                  id="directory-subtree"
                  checked={subtree}
                  onCheckedChange={(v) => {
                    setSubtree(v === true);
                    resetPage();
                  }}
                />
                <Label htmlFor="directory-subtree" className="font-normal">
                  Include sub-containers
                </Label>
              </div>
            </div>
            <p className="text-sm break-words">
              {plural(objects.length, "object")} in <span className="font-medium">{containerPath}</span>
              {subtree ? " and below" : ""}
            </p>
          </div>
          {objects.length === 0 ? (
            <EmptyState
              icon={SearchXIcon}
              title={filtersActive ? "Nothing matches these filters" : "This container is empty"}
              action={
                filtersActive ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery("");
                      setType("all");
                      setStatus("all");
                    }}
                  >
                    Clear filters
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "newUser" })}>
                    New user
                  </Button>
                )
              }
            />
          ) : (
            <ObjectTable
              world={world}
              objects={pageItems}
              nowMs={nowMs}
              selectedId={selected?.id ?? null}
              sort={sort}
              onSort={(key) => {
                setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
                resetPage();
              }}
              onSelect={selectObject}
              actionsFor={actionsFor}
              labelledBy="directory-title"
            />
          )}
          {pageCount > 1 && (
            <nav aria-label="Directory pages" className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-sm">
              <span>
                {(currentPage * PAGE_SIZE + 1).toLocaleString("en-GB")}–{Math.min(objects.length, (currentPage + 1) * PAGE_SIZE).toLocaleString("en-GB")} of {objects.length.toLocaleString("en-GB")}
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
                  Previous page
                </Button>
                <Button size="sm" variant="outline" disabled={currentPage >= pageCount - 1} onClick={() => setPage(currentPage + 1)}>
                  Next page
                </Button>
              </span>
            </nav>
          )}
        </section>
        <Splitter
          orientation="vertical"
          value={inspectorWidth}
          min={380}
          max={900}
          onChange={setInspectorWidth}
          label="Resize details panel"
          controls="object-inspector"
          className="hidden xl:block"
        />
        <section
          id="object-inspector"
          aria-label="Object details"
          className="min-w-0 border-t xl:w-[var(--inspector-w)] xl:shrink-0 xl:overflow-y-auto xl:border-t-0"
          style={{ "--inspector-w": `${inspectorWidth}px` } as CSSProperties}
        >
          <ObjectInspector
            world={world}
            obj={selected}
            nowMs={nowMs}
            actions={selected ? actionsFor(selected) : []}
            onAddToGroup={() => selected && setDialog({ kind: "addToGroup", id: selected.id })}
            onAddMembers={() => selected && setDialog({ kind: "addMembers", id: selected.id })}
            onShowDomain={() => selectContainer("domain")}
          />
        </section>
      </div>

      {dialog?.kind === "newUser" && (
        <NewUserDialog
          open
          onOpenChange={closeDialog}
          world={world}
          defaultContainerId={container.id}
          onCreated={(id) => {
            const created = getObject(world, id) ?? engine.world.users[id];
            useUiStore.getState().showInDirectory(id, created?.parentId ?? container.id);
          }}
        />
      )}
      {dialog?.kind === "newGroup" && (
        <NewGroupDialog
          open
          onOpenChange={closeDialog}
          world={world}
          defaultContainerId={container.id}
          onCreated={(id) => useUiStore.getState().showInDirectory(id, engine.world.groups[id]?.parentId ?? container.id)}
        />
      )}
      {dialog?.kind === "editUser" && dialogObject?.kind === "user" && <EditUserDialog open onOpenChange={closeDialog} world={world} user={dialogObject} />}
      {dialog?.kind === "resetPassword" && dialogObject?.kind === "user" && (
        <ResetPasswordDialog open onOpenChange={closeDialog} world={world} user={dialogObject} lockedOut={accountState(world, dialogObject, nowMs).lockedOut} />
      )}
      {dialog?.kind === "move" && dialogObject && <MoveObjectDialog open onOpenChange={closeDialog} world={world} obj={dialogObject} />}
      {dialog?.kind === "addToGroup" && dialogObject && (
        <PickObjectsDialog
          open
          onOpenChange={closeDialog}
          title={`Add ${objectName(dialogObject)} to a group`}
          description="Membership takes effect on the account's next sign-in token, which the lab evaluates immediately."
          multiple={false}
          confirmLabel="Add to group"
          candidates={Object.values(world.groups)
            .filter((g) => g.id !== dialogObject.id && !directGroups(world, dialogObject.id).some((d) => d.id === g.id) && primaryGroupOf(world, dialogObject)?.id !== g.id)
            .sort((a, b) => a.sam.localeCompare(b.sam))}
          onConfirm={([groupId]) => {
            const group = world.groups[groupId];
            return formAction(() => engine.addGroupMembers(groupId, [dialogObject.id], UI), {
              message: `Added ${dialogObject.sam} to ${group?.sam ?? "the group"}.`,
              command: `Add-ADGroupMember -Identity ${group ? psIdentity(group) : groupId} -Members ${psIdentity(dialogObject)}`,
            });
          }}
        />
      )}
      {dialog?.kind === "addMembers" && dialogObject?.kind === "group" && (
        <PickObjectsDialog
          open
          onOpenChange={closeDialog}
          title={`Add members to ${dialogObject.sam}`}
          description={`${dialogObject.scope === "DomainLocal" ? "Domain local" : dialogObject.scope} group: nesting rules for its scope are enforced.`}
          multiple
          confirmLabel="Add members"
          candidates={[...Object.values(world.users), ...Object.values(world.groups), ...Object.values(world.computers)]
            .filter((o) => o.id !== dialogObject.id && !dialogObject.memberIds.includes(o.id))
            .sort((a, b) => objectName(a).localeCompare(objectName(b)))}
          onConfirm={(ids) => {
            const names = ids.map((id) => getObject(world, id)).filter((o): o is DirectoryObject => Boolean(o));
            return formAction(() => engine.addGroupMembers(dialogObject.id, ids, UI), {
              message: `Added ${plural(ids.length, "member")} to ${dialogObject.sam}.`,
              command: `Add-ADGroupMember -Identity ${psIdentity(dialogObject)} -Members ${names.map((o) => psIdentity(o)).join(",")}`,
            });
          }}
        />
      )}
    </div>
  );
}
