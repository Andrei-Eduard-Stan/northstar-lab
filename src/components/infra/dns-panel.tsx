import { useId, useState, type FormEvent } from "react";
import { MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm } from "@/hooks/use-confirm";
import { dnsRecords, fqdn, resolveName, zoneName, type Resolution } from "@/lab/infra";
import type { DnsRecord, World } from "@/lab/types";
import { formAction, labAction } from "@/lib/lab-actions";
import { engine } from "@/state/lab";

const SRC = { source: "Infrastructure" } as const;

function RecordDialog({ world, record, onClose }: { world: World; record: DnsRecord | null; onClose: () => void }) {
  const id = useId();
  const zone = zoneName(world);
  const [name, setName] = useState(record?.name ?? "");
  const [type, setType] = useState<"A" | "CNAME">(record?.type === "CNAME" ? "CNAME" : "A");
  const [data, setData] = useState(record?.data ?? "");
  const [ttl, setTtl] = useState(String(record?.ttl ?? 3600));
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const seconds = Number(ttl);
    if (!Number.isInteger(seconds)) return setError("TTL is a whole number of seconds.");
    const result = record
      ? formAction(() => engine.updateDnsRecord(record.id, { data, ttl: seconds }, SRC), {
          message: `Updated ${fqdn(world, record.name)}.`,
          command: `Remove-DnsServerResourceRecord -ZoneName ${zone} -Name ${record.name} -RRType ${record.type} -RecordData ${record.data} -ComputerName NS-DC01 -Force; Add-DnsServerResourceRecord${record.type === "A" ? `A -IPv4Address ${data}` : `CName -HostNameAlias ${data}`} -ZoneName ${zone} -Name ${record.name} -ComputerName NS-DC01`,
        })
      : formAction(() => engine.addDnsRecord({ name, type, data, ttl: seconds }, SRC), {
          message: `Created ${type} record ${name}.`,
          command: `Add-DnsServerResourceRecord${type === "A" ? `A -IPv4Address ${data}` : `CName -HostNameAlias ${data}`} -ZoneName ${zone} -Name ${name} -ComputerName NS-DC01`,
        });
    setError(result);
    if (!result) onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{record ? `Edit ${fqdn(world, record.name)}` : `New record in ${zone}`}</DialogTitle>
          <DialogDescription>{record ? `${record.type} record. Saving makes it static.` : "Static records aren't updated when a computer's address changes."}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          {!record && (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value)} className="ns-mono" autoComplete="off" placeholder="intranet" />
              </div>
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-sm font-medium">Type</legend>
                <RadioGroup value={type} onValueChange={(v) => setType(v as "A" | "CNAME")} className="flex gap-4">
                  <div className="flex items-center gap-2">
                    <RadioGroupItem id={`${id}-a`} value="A" />
                    <Label htmlFor={`${id}-a`} className="font-normal">
                      Host (A)
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem id={`${id}-cname`} value="CNAME" />
                    <Label htmlFor={`${id}-cname`} className="font-normal">
                      Alias (CNAME)
                    </Label>
                  </div>
                </RadioGroup>
              </fieldset>
            </>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-data`}>{type === "A" ? "IPv4 address" : "Target host name"}</Label>
            <Input id={`${id}-data`} value={data} onChange={(e) => setData(e.target.value)} className="ns-mono" autoComplete="off" placeholder={type === "A" ? "10.10.10.30" : "ns-app01.northstar.test"} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-ttl`}>TTL (seconds)</Label>
            <Input id={`${id}-ttl`} value={ttl} onChange={(e) => setTtl(e.target.value)} inputMode="numeric" className="ns-mono w-32" autoComplete="off" />
          </div>
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertDescription className="whitespace-normal">{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">{record ? "Save record" : "Create record"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DnsPanel({ world }: { world: World }) {
  const id = useId();
  const confirm = useConfirm();
  const [query, setQuery] = useState("");
  const [showClients, setShowClients] = useState(false);
  const [dialog, setDialog] = useState<{ record: DnsRecord | null } | null>(null);
  const [lookup, setLookup] = useState("");
  const [answer, setAnswer] = useState<Resolution | null>(null);
  const q = query.trim().toLowerCase();
  const all = dnsRecords(world, { includeDynamicClients: showClients });
  const clientCount = dnsRecords(world).length - world.dnsRecords.length;
  const records = all.filter((r) => !q || r.name.includes(q) || r.data.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
  const remove = async (r: DnsRecord) => {
    if (!(await confirm({ title: `Delete ${r.type} record ${fqdn(world, r.name)}?`, description: `Clients stop getting ${r.data} for this name.`, confirmLabel: "Delete record", destructive: true }))) return;
    labAction(() => engine.removeDnsRecord(r.id, SRC), { message: `Deleted ${r.type} record ${r.name}.`, command: `Remove-DnsServerResourceRecord -ZoneName ${r.zone} -Name ${r.name} -RRType ${r.type} -RecordData ${r.data} -ComputerName NS-DC01 -Force` });
  };
  return (
    <div className="space-y-6">
      <section aria-labelledby={`${id}-zone`} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-zone`} className="mr-auto text-base font-semibold">
            Zone {zoneName(world)}
          </h2>
          <Button size="sm" onClick={() => setDialog({ record: null })}>
            <PlusIcon aria-hidden="true" />
            New record
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-[12rem] flex-1 gap-1.5">
            <Label htmlFor={`${id}-search`}>Search records</Label>
            <Input id={`${id}-search`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          <div className="flex h-9 items-center gap-2">
            <Checkbox id={`${id}-clients`} checked={showClients} onCheckedChange={(v) => setShowClients(v === true)} />
            <Label htmlFor={`${id}-clients`} className="font-normal">
              Show the {clientCount} records client computers register themselves
            </Label>
          </div>
        </div>
        <Table aria-labelledby={`${id}-zone`} className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col">Type</TableHead>
              <TableHead scope="col">Data</TableHead>
              <TableHead scope="col">TTL</TableHead>
              <TableHead scope="col">Registration</TableHead>
              <TableHead scope="col">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((r) => {
              const editable = !r.id.startsWith("dyn-") && (r.type === "A" || r.type === "CNAME");
              return (
                <TableRow key={r.id}>
                  <TableHead scope="row" className="ns-mono h-auto py-1.5 align-top text-xs font-medium whitespace-normal break-all">
                    {r.name}
                  </TableHead>
                  <TableCell className="py-1.5 align-top">{r.type}</TableCell>
                  <TableCell className="ns-mono py-1.5 align-top text-xs whitespace-normal break-all">{r.data}</TableCell>
                  <TableCell className="py-1.5 align-top text-xs">{r.ttl}</TableCell>
                  <TableCell className="py-1.5 align-top">
                    <StatusBadge tone={r.dynamic ? "info" : "neutral"}>{r.dynamic ? "Dynamic" : "Static"}</StatusBadge>
                  </TableCell>
                  <TableCell className="py-1 align-top">
                    {!r.id.startsWith("dyn-") && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="size-7" aria-label={`Actions for ${r.type} record ${r.name}`}>
                            <MoreHorizontalIcon aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {editable && <DropdownMenuItem onSelect={() => setDialog({ record: r })}>Edit</DropdownMenuItem>}
                          <DropdownMenuItem variant="destructive" onSelect={() => void remove(r)}>
                            Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {records.length === 0 && <p className="text-sm text-muted-foreground">No records match that search.</p>}
      </section>
      <section aria-labelledby={`${id}-lookup`} className="space-y-3">
        <h2 id={`${id}-lookup`} className="text-base font-semibold">
          Look up a name from NS-ADM01
        </h2>
        <form
          noValidate
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (lookup.trim()) setAnswer(resolveName(world, lookup.trim(), engine.adminEndpoint(world)));
          }}
        >
          <div className="grid min-w-[12rem] flex-1 gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input id={`${id}-name`} value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="ns-prt01" className="ns-mono" autoComplete="off" />
          </div>
          <Button type="submit" variant="outline" disabled={!lookup.trim()}>
            Look up
          </Button>
        </form>
        {answer && (
          <div role="status" className="rounded-md border p-3 text-sm">
            {answer.ok ? (
              <ul className="space-y-1">
                {answer.answers.map((r) => (
                  <li key={r.id} className="ns-mono text-xs break-all">
                    {fqdn(world, r.name)} {r.type} {r.data}
                  </li>
                ))}
              </ul>
            ) : (
              <p>{answer.error === "timeout" ? "No DNS server answered." : `${answer.query}: DNS name does not exist.`}</p>
            )}
          </div>
        )}
      </section>
      {dialog && <RecordDialog world={world} record={dialog.record} onClose={() => setDialog(null)} />}
    </div>
  );
}
