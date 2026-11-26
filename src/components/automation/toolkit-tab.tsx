import { useId } from "react";
import { FileCodeIcon, RotateCcwIcon, TerminalIcon, Trash2Icon } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Section } from "@/components/identity/shared";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/hooks/use-confirm";
import { ITTOOLKIT_PSM1 } from "@/lab/toolkit-source";
import { moduleFunctions, TOOLKIT_LOG, TOOLKIT_MODULE } from "@/lib/automation-ui";
import { labAction } from "@/lib/lab-actions";
import { session, useWorkspaceVersion, workspace } from "@/state/lab";

export function ToolkitTab() {
  const id = useId();
  const confirm = useConfirm();
  const navigate = useNavigate();
  useWorkspaceVersion();
  const source = workspace.read(TOOLKIT_MODULE);
  const log = workspace.read(TOOLKIT_LOG);
  const functions = source ? moduleFunctions(source, ITTOOLKIT_PSM1) : [];
  const exported = functions.filter((f) => f.exported);
  const internal = functions.filter((f) => !f.exported);
  const modified = source !== null && source !== ITTOOLKIT_PSM1;
  const logLines = log ? log.trimEnd().split(/\r?\n/) : [];

  const runExample = (code: string) => {
    session.run(`Import-Module .\\${TOOLKIT_MODULE} -Force\n${code}`);
    navigate("/terminal");
  };

  const restore = async () => {
    const ok = await confirm({
      title: "Restore the shipped ITToolkit module?",
      description: "Your changes to C:\\Lab\\ITToolkit.psm1 are replaced with the original module. Save a copy in the Terminal editor first if you want to keep them.",
      confirmLabel: "Restore",
      destructive: true,
    });
    if (!ok) return;
    labAction(
      () => {
        const r = workspace.write(TOOLKIT_MODULE, ITTOOLKIT_PSM1);
        if (!r.ok) throw new Error(r.error);
      },
      { message: "Restored ITToolkit.psm1" },
    );
  };

  const clearLog = async () => {
    const ok = await confirm({ title: "Clear ITToolkit.log?", description: "The toolkit starts a new log on its next run.", confirmLabel: "Clear", destructive: true });
    if (ok) labAction(() => workspace.remove(TOOLKIT_LOG), { message: "Cleared ITToolkit.log" });
  };

  return (
    <div className="space-y-6">
      <section aria-labelledby={`${id}-mod`} className="space-y-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id={`${id}-mod`} className="mr-auto text-lg font-semibold">
            IT Support PowerShell Toolkit
          </h2>
          {source === null ? <StatusBadge tone="warning">Module missing</StatusBadge> : <StatusBadge tone={modified ? "info" : "neutral"}>{modified ? "Edited by you" : "As shipped"}</StatusBadge>}
        </div>
        <p className="text-sm">
          A module in <code className="ns-mono">C:\Lab\{TOOLKIT_MODULE}</code>. Every function returns objects, logs to <code className="ns-mono">C:\Lab\{TOOLKIT_LOG}</code>, respects your persona's rights, and verifies any change it makes. It's yours to extend: add a function in the editor and it shows here.
        </p>
        <p className="text-sm">
          In the console: <code className="ns-mono">Import-Module .\{TOOLKIT_MODULE}</code>, then <code className="ns-mono">Get-Command -Module ITToolkit</code> and <code className="ns-mono">Get-Help Get-ITDeviceHealth -Full</code>.
        </p>
        <div className="flex flex-wrap gap-2">
          {source !== null && (
            <Button size="sm" variant="outline" asChild>
              <Link to={`/terminal?file=${encodeURIComponent(TOOLKIT_MODULE)}`}>
                <FileCodeIcon aria-hidden="true" /> Open in the editor
              </Link>
            </Button>
          )}
          {(modified || source === null) && (
            <Button size="sm" variant="outline" onClick={() => void restore()}>
              <RotateCcwIcon aria-hidden="true" /> {source === null ? "Restore the module" : "Restore the shipped version"}
            </Button>
          )}
        </div>
      </section>

      <Section title={`Exported functions (${exported.length})`}>
        {exported.length === 0 ? (
          <p className="text-sm">{source === null ? "The module file isn't in C:\\Lab." : "No public functions found in the module."}</p>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {exported.map((f) => (
              <li key={f.name} className="space-y-2 rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="ns-mono mr-auto text-sm font-semibold">{f.name}</h3>
                  {f.custom && <StatusBadge tone="info">Added by you</StatusBadge>}
                </div>
                <p className="text-sm">{f.synopsis || "No synopsis: add comment-based help (.SYNOPSIS) to the function."}</p>
                {f.example && (
                  <>
                    <pre className="ns-mono overflow-x-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{f.example}</pre>
                    <Button size="sm" variant="outline" onClick={() => runExample(f.example as string)}>
                      <TerminalIcon aria-hidden="true" /> Run in the console<span className="sr-only">: {f.name}</span>
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {internal.length > 0 && (
          <p className="text-sm">
            Private to the module (not in Export-ModuleMember): {internal.map((f) => f.name).join(", ")}. Add a function to the Export-ModuleMember line to make it available after Import-Module.
          </p>
        )}
      </Section>

      <Section
        title="ITToolkit.log"
        actions={
          logLines.length > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => void clearLog()}>
              <Trash2Icon aria-hidden="true" /> Clear log
            </Button>
          ) : undefined
        }
      >
        {logLines.length === 0 ? (
          <p className="text-sm">Nothing logged yet. Run a toolkit function and its entries appear here.</p>
        ) : (
          <>
            <p className="text-sm">
              Last {Math.min(50, logLines.length)} of {logLines.length} entries, newest last.
            </p>
            <pre className="ns-mono max-h-80 overflow-auto rounded bg-muted p-2 text-xs">{logLines.slice(-50).join("\n")}</pre>
          </>
        )}
      </Section>
    </div>
  );
}
