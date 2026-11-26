import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Facts } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DEFAULT_RULES } from "@/lab/azure";
import type { AzNsg, NsgRule } from "@/lab/types";
import { formAction } from "@/lib/lab-actions";
import { engine } from "@/state/lab";

export const AZ = { source: "Azure portal" } as const;

export function AzFacts({ rows }: { rows: [string, ReactNode][] }) {
  return <Facts rows={rows} />;
}

export function RuleTable({ nsg, showDefault, onEdit, onDelete }: { nsg: AzNsg; showDefault: boolean; onEdit?: (r: NsgRule) => void; onDelete?: (r: NsgRule) => void }) {
  const rows = [...nsg.rules.map((r) => ({ r, d: false })), ...(showDefault ? DEFAULT_RULES.map((r) => ({ r, d: true })) : [])].sort((a, b) => (a.r.direction === b.r.direction ? a.r.priority - b.r.priority : a.r.direction === "Inbound" ? -1 : 1));
  return (
    <Table aria-label={`Security rules in ${nsg.name}`} className="text-sm">
      <TableHeader>
        <TableRow>
          <TableHead>Priority</TableHead>
          <TableHead>Name</TableHead>
          <TableHead>Direction</TableHead>
          <TableHead>Port</TableHead>
          <TableHead>Protocol</TableHead>
          <TableHead>Source</TableHead>
          <TableHead>Destination</TableHead>
          <TableHead>Action</TableHead>
          {(onEdit || onDelete) && (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ r, d }) => (
          <TableRow key={`${r.direction}-${r.name}`} className={d ? "text-muted-foreground" : undefined}>
            <TableCell>{r.priority}</TableCell>
            <TableCell className="break-all whitespace-normal">
              {r.name}
              {r.description && <span className="block text-xs">{r.description}</span>}
            </TableCell>
            <TableCell>{r.direction}</TableCell>
            <TableCell>{r.destinationPortRange === "*" ? "Any" : r.destinationPortRange}</TableCell>
            <TableCell>{r.protocol === "*" ? "Any" : r.protocol}</TableCell>
            <TableCell className="ns-mono text-xs break-all whitespace-normal">{r.sourceAddressPrefix === "*" ? "Any" : r.sourceAddressPrefix}</TableCell>
            <TableCell className="ns-mono text-xs break-all whitespace-normal">{r.destinationAddressPrefix === "*" ? "Any" : r.destinationAddressPrefix}</TableCell>
            <TableCell>
              <StatusBadge tone={r.access === "Allow" ? "success" : "danger"}>{r.access}</StatusBadge>
            </TableCell>
            {(onEdit || onDelete) && (
              <TableCell>
                {!d && (
                  <div className="flex gap-1">
                    {onEdit && (
                      <Button size="sm" variant="ghost" onClick={() => onEdit(r)} aria-label={`Edit rule ${r.name}`}>
                        Edit
                      </Button>
                    )}
                    {onDelete && (
                      <Button size="sm" variant="ghost" onClick={() => onDelete(r)} aria-label={`Delete rule ${r.name}`}>
                        Delete
                      </Button>
                    )}
                  </div>
                )}
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Field({ id, label, value, onChange, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

function Choice<T extends string>({ id, label, value, onChange, options }: { id: string; label: string; value: T; onChange: (v: T) => void; options: T[] }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {o === "*" ? "Any" : o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Add or edit one NSG rule (the portal's PUT on a single rule). */
export function NsgRuleDialog({ nsg, rule, onClose }: { nsg: AzNsg; rule: NsgRule | null; onClose: () => void }) {
  const id = useId();
  const [draft, setDraft] = useState<NsgRule>(
    rule ?? { name: "", priority: 200, direction: "Inbound", access: "Allow", protocol: "Tcp", sourceAddressPrefix: "*", sourcePortRange: "*", destinationAddressPrefix: "*", destinationPortRange: "443", description: "" },
  );
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof NsgRule>(key: K, value: NsgRule[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean: NsgRule = { ...draft, name: draft.name.trim(), priority: Number(draft.priority) };
    const problem = formAction(() => engine.azure.upsertNsgRule(nsg.id, clean, { ...AZ, originalName: rule?.name }), {
      message: `${rule ? "Updated" : "Added"} rule ${clean.name} on ${nsg.name}.`,
      command: `Get-AzNetworkSecurityGroup -Name ${nsg.name} -ResourceGroupName ${nsg.resourceGroup} | ${rule ? "Set" : "Add"}-AzNetworkSecurityRuleConfig -Name ${clean.name} -Priority ${clean.priority} -Direction ${clean.direction} -Access ${clean.access} -Protocol ${clean.protocol} -SourceAddressPrefix ${clean.sourceAddressPrefix} -SourcePortRange * -DestinationAddressPrefix ${clean.destinationAddressPrefix} -DestinationPortRange ${clean.destinationPortRange} | Set-AzNetworkSecurityGroup`,
    });
    setError(problem);
    if (!problem) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{rule ? `Edit ${rule.name}` : `Add a security rule to ${nsg.name}`}</DialogTitle>
          <DialogDescription>Priorities run from 100 (evaluated first) to 4096. Sources and destinations take *, an IP address, a CIDR range or a service tag such as Internet or VirtualNetwork.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-name`} label="Name" value={draft.name} onChange={(v) => set("name", v)} />
          <Field id={`${id}-prio`} label="Priority" value={String(draft.priority)} onChange={(v) => set("priority", Number(v.replace(/\D/g, "")) || 0)} />
          <Choice id={`${id}-dir`} label="Direction" value={draft.direction} onChange={(v) => set("direction", v)} options={["Inbound", "Outbound"]} />
          <Choice id={`${id}-acc`} label="Action" value={draft.access} onChange={(v) => set("access", v)} options={["Allow", "Deny"]} />
          <Choice id={`${id}-proto`} label="Protocol" value={draft.protocol} onChange={(v) => set("protocol", v)} options={["Tcp", "Udp", "Icmp", "*"]} />
          <Field id={`${id}-port`} label="Destination port ranges" value={draft.destinationPortRange} onChange={(v) => set("destinationPortRange", v)} hint="For example 443, 80,443 or 1000-2000; * for any." />
          <Field id={`${id}-src`} label="Source" value={draft.sourceAddressPrefix} onChange={(v) => set("sourceAddressPrefix", v)} />
          <Field id={`${id}-dst`} label="Destination" value={draft.destinationAddressPrefix} onChange={(v) => set("destinationAddressPrefix", v)} />
          <div className="sm:col-span-2">
            <Field id={`${id}-desc`} label="Description" value={draft.description ?? ""} onChange={(v) => set("description", v)} />
          </div>
          {error && (
            <p role="alert" className="text-sm break-words text-red-800 sm:col-span-2 dark:text-red-300">
              {error}
            </p>
          )}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{rule ? "Save rule" : "Add rule"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
