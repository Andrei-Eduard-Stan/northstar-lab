import { useId, useMemo, useState } from "react";
import { FileCodeIcon, PlayIcon, SearchCheckIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AZ } from "@/components/azure/shared";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/hooks/use-confirm";
import { canRead, rgScope } from "@/lab/azure";
import { bicepDeploy, formatWhatIf, runWhatIf, type BicepRun } from "@/lab/iac/deploy";
import { runTerraform, STATE_FILE } from "@/lab/iac/terraform";
import type { AzDeployment, World } from "@/lab/types";
import { lineTone, parseParams, TF_ACTIONS, type OutputLine } from "@/lib/deployments-ui";
import { errorText } from "@/lib/lab-actions";
import { formatDateTime } from "@/lib/lab-format";
import { useUiStore } from "@/lib/store";
import { engine, useWorkspaceVersion, workspace } from "@/state/lab";

const TONE_CLASS: Record<ReturnType<typeof lineTone>, string> = {
  plain: "",
  add: "text-emerald-700 dark:text-emerald-400",
  change: "text-amber-700 dark:text-amber-400",
  remove: "text-red-700 dark:text-red-400",
  error: "text-red-700 dark:text-red-400",
  muted: "text-muted-foreground",
};

function OutputPanel({ label, lines }: { label: string; lines: OutputLine[] }) {
  return (
    <pre aria-label={label} tabIndex={0} className="ns-mono max-h-[28rem] overflow-auto rounded-md border bg-muted/40 p-3 text-xs leading-5 whitespace-pre-wrap break-words">
      {lines.map((l, i) => (
        <span key={i} className={`block ${TONE_CLASS[l.error ? "error" : lineTone(l.text)]}`}>
          {l.text || " "}
        </span>
      ))}
    </pre>
  );
}

function BicepDeploy({ world, userId }: { world: World; userId: string }) {
  const id = useId();
  useWorkspaceVersion();
  const files = workspace
    .list()
    .filter((f) => /\.bicep$/i.test(f.name))
    .map((f) => f.name);
  const groups = world.azure.resourceGroups.filter((g) => canRead(world, userId, rgScope(world.azure, g.name))).map((g) => g.name);
  const [file, setFile] = useState(files.includes("main.bicep") ? "main.bicep" : (files[0] ?? ""));
  const [group, setGroup] = useState(groups.includes("rg-sandbox-uks") ? "rg-sandbox-uks" : (groups[0] ?? ""));
  const [paramText, setParamText] = useState("");
  const [output, setOutput] = useState<{ title: string; lines: OutputLine[] } | null>(null);

  const run = (): BicepRun | null => {
    const source = workspace.read(file);
    if (!file || source === null) {
      toast.error("Choose a .bicep file from C:\\Lab.");
      return null;
    }
    const parsed = parseParams(paramText);
    if ("error" in parsed) {
      toast.error(parsed.error);
      return null;
    }
    return { source, file, resourceGroup: group, params: parsed.values };
  };

  const whatIf = () => {
    const r = run();
    if (!r) return;
    try {
      const wi = runWhatIf(engine, r, AZ);
      setOutput({ title: `What-if: ${file} → ${group}`, lines: formatWhatIf(engine, r, wi.steps).map((text) => ({ text })) });
    } catch (error) {
      setOutput({ title: `What-if: ${file} → ${group}`, lines: [{ text: errorText(error), error: true }] });
    }
  };

  const deploy = () => {
    const r = run();
    if (!r) return;
    try {
      const dep = bicepDeploy(engine, r, AZ);
      const lines: OutputLine[] = [{ text: `Deployment ${dep.name} to ${dep.resourceGroup}: ${dep.state}` }, { text: "" }];
      for (const res of dep.resources) lines.push({ text: `${res.status === "Succeeded" ? "  " : "! "}${res.action.padEnd(9)} ${res.id.split("/").slice(-2).join("/")}${res.message && res.status !== "Succeeded" ? ` — ${res.message}` : ""}`, error: res.status === "Failed" });
      if (Object.keys(dep.outputs).length) lines.push({ text: "" }, { text: "Outputs:" }, ...Object.entries(dep.outputs).map(([k, v]) => ({ text: `  ${k} = ${v}` })));
      setOutput({ title: `Deployment: ${file} → ${group}`, lines });
      if (dep.state === "Succeeded") toast.success(`Deployed ${file} to ${group}`, { description: `PowerShell: New-AzResourceGroupDeployment -ResourceGroupName ${group} -TemplateFile .\\${file}` });
      else toast.error(`Deployment ${dep.name} failed: ${dep.resources.filter((x) => x.status === "Failed").length} resource(s) failed.`);
      useUiStore.getState().announce(`Deployment ${dep.state.toLowerCase()}.`);
    } catch (error) {
      setOutput({ title: `Deployment: ${file} → ${group}`, lines: [{ text: errorText(error), error: true }] });
      toast.error(errorText(error));
    }
  };

  return (
    <Section title="Deploy a Bicep file">
      <p className="text-sm">
        Runs the same what-if and deployment as <span className="ns-mono">New-AzResourceGroupDeployment</span>: changes go through Azure Resource Manager with your role, the resource group's locks and Azure Policy.
      </p>
      {files.length === 0 ? (
        <p className="text-sm">
          C:\Lab has no .bicep files. Create one in the <Link to="/terminal" className="underline">Terminal editor</Link>.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-[minmax(0,14rem)_minmax(0,14rem)_minmax(0,1fr)]">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-file`}>Bicep file</Label>
            <Select value={file} onValueChange={setFile}>
              <SelectTrigger id={`${id}-file`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {files.map((f) => (
                  <SelectItem key={f} value={f}>
                    {f}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Link to={`/terminal?file=${encodeURIComponent(file)}`} className="inline-flex items-center gap-1 text-xs underline">
              <FileCodeIcon className="size-3" aria-hidden="true" />
              Edit {file}
            </Link>
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-rg`}>Resource group</Label>
            <Select value={group} onValueChange={setGroup}>
              <SelectTrigger id={`${id}-rg`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groups.map((g) => (
                  <SelectItem key={g} value={g}>
                    {g}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid content-start gap-1.5">
            <Label htmlFor={`${id}-params`}>Parameters (optional, one name=value per line)</Label>
            <Textarea id={`${id}-params`} value={paramText} onChange={(e) => setParamText(e.target.value)} rows={2} className="ns-mono text-xs" placeholder="prefix=web" />
          </div>
          <div className="flex flex-wrap gap-2 md:col-span-3">
            <Button type="button" variant="outline" onClick={whatIf}>
              <SearchCheckIcon aria-hidden="true" />
              What-if
            </Button>
            <Button type="button" onClick={deploy}>
              <PlayIcon aria-hidden="true" />
              Deploy
            </Button>
          </div>
        </div>
      )}
      {output && (
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{output.title}</h3>
          <OutputPanel label={output.title} lines={output.lines} />
        </div>
      )}
    </Section>
  );
}

function TerraformPanel({ world }: { world: World }) {
  const confirm = useConfirm();
  useWorkspaceVersion();
  const tf = workspace.list().filter((f) => /\.tf$/i.test(f.name));
  const stateText = workspace.read(STATE_FILE);
  const managed = useMemo(() => {
    try {
      const st = stateText ? (JSON.parse(stateText) as { resources?: { mode: string; instances: unknown[] }[] }) : null;
      return (st?.resources ?? []).filter((r) => r.mode === "managed").reduce((n, r) => n + r.instances.length, 0);
    } catch {
      return 0;
    }
  }, [stateText]);
  const [output, setOutput] = useState<{ title: string; lines: OutputLine[]; code: number } | null>(null);

  const exec = (args: readonly string[]) => {
    const r = runTerraform(
      {
        engine,
        files: { list: () => workspace.list(), read: (n) => workspace.read(n), write: (n, c) => workspace.write(n, c), remove: (n) => workspace.remove(n) },
        env: (n) => (n === "ARM_SUBSCRIPTION_ID" ? world.azure.subscriptionId : null),
        inLab: true,
      },
      [...args],
    );
    setOutput({ title: `terraform ${args.join(" ")}`, lines: [...r.stdout.map((text) => ({ text })), ...r.stderr.map((text) => ({ text, error: true }))], code: r.exitCode });
    useUiStore.getState().announce(r.exitCode === 0 ? `terraform ${args[0]} finished.` : `terraform ${args[0]} failed.`);
  };

  const act = async (action: (typeof TF_ACTIONS)[number]) => {
    if (action.confirm) {
      const ok = await confirm({ title: action.confirm.title, description: action.confirm.description, confirmLabel: action.label, destructive: action.key === "destroy" });
      if (!ok) return;
    }
    exec([...action.args]);
  };

  return (
    <Section title="Terraform (C:\Lab)">
      <p className="text-sm">
        Runs the lab's Terraform on the .tf files in C:\Lab, signed in as your persona, with ARM_SUBSCRIPTION_ID set to the lab subscription. It's the same as typing <span className="ns-mono">terraform</span> in the Terminal, where you also get import, state, output and fmt.
      </p>
      <p className="text-sm">
        {tf.length ? (
          <>
            Configuration: {tf.map((f) => f.name).join(", ")} · State: {managed} {managed === 1 ? "resource" : "resources"}{" "}
            <Link to={`/terminal?file=${encodeURIComponent(tf[0].name)}`} className="underline">
              Edit {tf[0].name}
            </Link>
          </>
        ) : (
          "C:\\Lab has no .tf files."
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {TF_ACTIONS.map((a) => (
          <Button key={a.key} type="button" variant={a.key === "destroy" ? "destructive" : a.key === "apply" ? "default" : "outline"} onClick={() => void act(a)} disabled={!tf.length}>
            {a.label}
          </Button>
        ))}
      </div>
      {output && (
        <div className="space-y-1">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <span className="ns-mono">{output.title}</span>
            <StatusBadge tone={output.code === 0 ? "success" : "danger"}>exit {output.code}</StatusBadge>
          </h3>
          <OutputPanel label={`Output of ${output.title}`} lines={output.lines} />
        </div>
      )}
    </Section>
  );
}

function DeploymentRow({ d }: { d: AzDeployment }) {
  const [open, setOpen] = useState(false);
  const failed = d.resources.filter((r) => r.status === "Failed").length;
  return (
    <>
      <TableRow>
        <TableCell className="font-medium">{d.name}</TableCell>
        <TableCell>{d.resourceGroup}</TableCell>
        <TableCell>
          {d.source}
          <span className="ns-mono block text-xs">{d.file}</span>
        </TableCell>
        <TableCell>
          <StatusBadge tone={d.state === "Succeeded" ? "success" : "danger"}>{d.state}</StatusBadge>
          {failed > 0 && <span className="block text-xs">{failed} failed</span>}
        </TableCell>
        <TableCell>{formatDateTime(d.at)}</TableCell>
        <TableCell className="ns-mono text-xs break-all whitespace-normal">{d.by}</TableCell>
        <TableCell>
          <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide" : "Details"}
          </Button>
        </TableCell>
      </TableRow>
      {open && (
        <TableRow>
          <TableCell colSpan={7} className="whitespace-normal">
            <div className="space-y-2 text-sm">
              <ul className="space-y-1">
                {d.resources.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-baseline gap-x-2">
                    <StatusBadge tone={r.status === "Succeeded" ? "success" : r.status === "Skipped" ? "warning" : "danger"}>{r.status}</StatusBadge>
                    <span>{r.action}</span>
                    <span className="ns-mono text-xs break-all">{r.id.split("/").slice(-2).join("/")}</span>
                    {r.status !== "Succeeded" && r.message && <span className="w-full text-xs">{r.message}</span>}
                  </li>
                ))}
              </ul>
              {Object.keys(d.outputs).length > 0 && (
                <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                  {Object.entries(d.outputs).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="font-semibold">{k}</dt>
                      <dd className="ns-mono break-all">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

function DeploymentHistory({ world, userId }: { world: World; userId: string }) {
  const list = (world.azure.deployments ?? []).filter((d) => canRead(world, userId, rgScope(world.azure, d.resourceGroup)));
  return (
    <Section title="Deployment history">
      <p className="text-sm">Resource group deployments (Bicep), newest first. Terraform changes resources directly, so they appear in the Activity log rather than here, as in Azure.</p>
      {list.length === 0 ? (
        <p className="text-sm">No deployments yet.</p>
      ) : (
        <Table aria-label="Deployments" className="text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Deployment</TableHead>
              <TableHead>Resource group</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>State</TableHead>
              <TableHead>Time</TableHead>
              <TableHead>Deployed by</TableHead>
              <TableHead>
                <span className="sr-only">Details</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((d) => (
              <DeploymentRow key={`${d.id}-${d.at}`} d={d} />
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

export function DeploymentsTab({ world, userId }: { world: World; userId: string }) {
  return (
    <div className="space-y-6">
      <BicepDeploy world={world} userId={userId} />
      <TerraformPanel world={world} />
      <DeploymentHistory world={world} userId={userId} />
    </div>
  );
}
