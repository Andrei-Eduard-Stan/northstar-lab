import { CopyIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { runInConsole } from "@/lib/lab-checks";

/** One console command from a guided step, with Copy and (optionally) Run in console. */
export function CommandLine({ command, runnable = true }: { command: string; runnable?: boolean }) {
  const copy = () => {
    if (!navigator.clipboard?.writeText) {
      toast.error("Copying isn't available here: select the command instead.");
      return;
    }
    navigator.clipboard.writeText(command).then(
      () => toast.success("Command copied"),
      () => toast.error("Couldn't copy: select the command instead."),
    );
  };
  return (
    <div className="flex items-start gap-1 rounded-md border bg-muted/50">
      <pre className="min-w-0 flex-1 overflow-x-auto px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">
        <code>{command}</code>
      </pre>
      <div className="flex shrink-0 gap-0.5 p-0.5">
        <Button type="button" size="icon" variant="ghost" className="size-7" aria-label="Copy command" title="Copy" onClick={copy}>
          <CopyIcon aria-hidden="true" />
        </Button>
        {runnable && (
          <Button type="button" size="icon" variant="ghost" className="size-7" aria-label="Run in the console" title="Run in the console" onClick={() => runInConsole(command)}>
            <PlayIcon aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
