import { useEffect, useMemo, useState } from "react";
import { ChevronRightIcon, FolderIcon, FolderTreeIcon, NetworkIcon } from "lucide-react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { Container, World } from "@/lab/types";
import { ancestorsOf, childrenByParent, containerOptions } from "@/lib/directory-ui";
import { cn } from "@/lib/utils";

const DEFAULT_OPEN = ["domain", "ou-northstar", "ou-staff", "ou-groups"];

function directCounts(world: World): Map<string, number> {
  const counts = new Map<string, number>();
  for (const pool of [world.users, world.groups, world.computers]) {
    for (const obj of Object.values(pool)) counts.set(obj.parentId, (counts.get(obj.parentId) ?? 0) + 1);
  }
  return counts;
}

export function ContainerTree({ world, selectedId, onSelect, labelledBy }: { world: World; selectedId: string; onSelect: (id: string) => void; labelledBy: string }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(DEFAULT_OPEN));
  const children = useMemo(() => childrenByParent(world), [world]);
  const counts = useMemo(() => directCounts(world), [world]);

  // Reveal the selected container when it's chosen from elsewhere (a ticket, the console).
  useEffect(() => {
    const chain = ancestorsOf(world, selectedId);
    setOpen((current) => (chain.every((id) => current.has(id)) ? current : new Set([...current, ...chain])));
  }, [world, selectedId]);

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderNode = (c: Container, depth: number) => {
    const kids = children.get(c.id) ?? [];
    const expanded = open.has(c.id);
    const selected = c.id === selectedId;
    const Icon = c.kind === "domain" ? NetworkIcon : c.kind === "ou" ? FolderTreeIcon : FolderIcon;
    const count = counts.get(c.id) ?? 0;
    return (
      <li key={c.id}>
        <div className="flex items-center gap-0.5" style={{ paddingLeft: depth * 12 }}>
          {kids.length > 0 ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`${c.name} sub-containers`}
              onClick={() => toggle(c.id)}
              className="flex size-6 shrink-0 items-center justify-center rounded outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 transition-transform", expanded && "rotate-90")} />
            </button>
          ) : (
            <span className="size-6 shrink-0" aria-hidden="true" />
          )}
          <button
            type="button"
            aria-current={selected ? "true" : undefined}
            onClick={() => onSelect(c.id)}
            className={cn(
              "flex min-w-0 flex-1 items-start gap-1.5 rounded px-1.5 py-1 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-primary text-primary-foreground" : "hover:bg-muted",
            )}
          >
            <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", selected ? "text-primary-foreground" : "text-muted-foreground")} />
            <span className="min-w-0 flex-1 break-words">{c.name}</span>
            {count > 0 && (
              <span className="text-xs tabular-nums">
                {count}
                <span className="sr-only"> objects</span>
              </span>
            )}
          </button>
        </div>
        {expanded && kids.length > 0 && <ul>{kids.map((k) => renderNode(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <ul aria-labelledby={labelledBy} className="space-y-px">
      {(children.get(null) ?? []).map((c) => renderNode(c, 0))}
    </ul>
  );
}

/** Compact container picker for narrow screens. */
export function ContainerPicker({ world, selectedId, onSelect, id }: { world: World; selectedId: string; onSelect: (id: string) => void; id: string }) {
  const options = useMemo(() => containerOptions(world), [world]);
  return (
    <NativeSelect id={id} value={selectedId} onChange={(e) => onSelect(e.target.value)} className="w-full">
      {options.map((o) => (
        <NativeSelectOption key={o.id} value={o.id}>
          {`${"\u00a0\u00a0".repeat(o.depth)}${o.name}`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}
