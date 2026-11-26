import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon, MonitorIcon, MoreHorizontalIcon, UserIcon, UsersIcon } from "lucide-react";
import { Fragment } from "react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DirectoryObject, World } from "@/lab/types";
import { objectDetail, objectName, objectStatuses, objectTypeLabel } from "@/lib/object-status";
import { cn } from "@/lib/utils";

export interface ObjectAction {
  id: string;
  label: string;
  run: () => void;
  destructive?: boolean;
  /** Shown as a button in the inspector header (the rest go in its More menu). */
  primary?: boolean;
}

export type SortKey = "name" | "type" | "sam" | "detail" | "status";
export interface SortState {
  key: SortKey;
  dir: "asc" | "desc";
}

export function ObjectIcon({ obj, className }: { obj: DirectoryObject; className?: string }) {
  const Icon = obj.kind === "user" ? UserIcon : obj.kind === "group" ? UsersIcon : MonitorIcon;
  return <Icon aria-hidden="true" className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

function MenuItems({ actions, kind }: { actions: ObjectAction[]; kind: "dropdown" | "context" }) {
  const Item = kind === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Separator = kind === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  return (
    <>
      {actions.map((action, index) => (
        <Fragment key={action.id}>
          {action.destructive && index > 0 && <Separator />}
          <Item variant={action.destructive ? "destructive" : "default"} onSelect={() => action.run()}>
            {action.label}
          </Item>
        </Fragment>
      ))}
    </>
  );
}

export function ObjectActionsMenu({ actions, label, triggerLabel }: { actions: ObjectAction[]; label: string; triggerLabel?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {triggerLabel ? (
          <Button variant="outline" size="sm">
            {triggerLabel}
            <MoreHorizontalIcon aria-hidden="true" />
          </Button>
        ) : (
          <Button variant="ghost" size="icon" className="size-7" aria-label={label}>
            <MoreHorizontalIcon aria-hidden="true" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <MenuItems actions={actions} kind="dropdown" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const COLUMNS: { key: SortKey; label: string; className?: string }[] = [
  { key: "name", label: "Name" },
  { key: "sam", label: "Account", className: "hidden sm:table-cell" },
  { key: "detail", label: "Details", className: "hidden md:table-cell" },
  { key: "status", label: "Status" },
];

export function ObjectTable({
  world,
  objects,
  nowMs,
  selectedId,
  sort,
  onSort,
  onSelect,
  actionsFor,
  labelledBy,
}: {
  world: World;
  objects: DirectoryObject[];
  nowMs: number;
  selectedId: string | null;
  sort: SortState;
  onSort: (key: SortKey) => void;
  onSelect: (id: string) => void;
  actionsFor: (obj: DirectoryObject) => ObjectAction[];
  labelledBy: string;
}) {
  return (
    <Table aria-labelledby={labelledBy} className="text-sm">
      <TableHeader className="sticky top-0 z-[1] bg-card">
        <TableRow className="hover:bg-transparent">
          {COLUMNS.map((col) => {
            const active = sort.key === col.key;
            const SortIcon = !active ? ArrowUpDownIcon : sort.dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
            return (
              <TableHead key={col.key} scope="col" className={cn("h-9", col.className)} aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}>
                <button
                  type="button"
                  onClick={() => onSort(col.key)}
                  className="-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {col.label}
                  <SortIcon aria-hidden="true" className={cn("size-3.5", !active && "opacity-50")} />
                </button>
              </TableHead>
            );
          })}
          <TableHead scope="col" className="h-9 w-10">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {objects.map((obj) => {
          const selected = obj.id === selectedId;
          const actions = actionsFor(obj);
          const name = objectName(obj);
          return (
            <ContextMenu key={obj.id}>
              <ContextMenuTrigger asChild>
                <TableRow className={cn(selected && "bg-primary/10 shadow-[inset_3px_0_0_var(--primary)] hover:bg-primary/10")}>
                  <TableHead scope="row" className="h-auto py-1.5 font-normal whitespace-normal">
                    <button
                      type="button"
                      data-object-id={obj.id}
                      aria-current={selected ? "true" : undefined}
                      onClick={() => onSelect(obj.id)}
                      className="flex min-w-0 items-start gap-2 rounded px-1 py-0.5 text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ObjectIcon obj={obj} className="mt-0.5" />
                      <span className="grid min-w-0">
                        <span className="font-medium break-words">{name}</span>
                        <span className="text-xs break-words">{objectTypeLabel(obj)}</span>
                      </span>
                    </button>
                  </TableHead>
                  <TableCell className="ns-mono hidden py-1.5 align-top text-xs whitespace-normal break-all sm:table-cell">{obj.kind === "computer" ? obj.cn : obj.sam}</TableCell>
                  <TableCell className="hidden min-w-[10rem] py-1.5 align-top text-xs whitespace-normal md:table-cell">{objectDetail(obj)}</TableCell>
                  <TableCell className="py-1.5 align-top">
                    <div className="flex flex-wrap gap-1">
                      {objectStatuses(world, obj, nowMs).map((s) => (
                        <StatusBadge key={s.label} tone={s.tone}>
                          {s.label}
                        </StatusBadge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="py-1 align-top">
                    <ObjectActionsMenu actions={actions} label={`Actions for ${name}`} />
                  </TableCell>
                </TableRow>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <MenuItems actions={actions} kind="context" />
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </TableBody>
    </Table>
  );
}
