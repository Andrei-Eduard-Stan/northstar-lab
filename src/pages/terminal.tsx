import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { FileCodeIcon, FilePlusIcon, FileTextIcon, PlayIcon, SaveIcon } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ConsolePanel } from "@/components/console-panel";
import { LiveStatus } from "@/components/live-status";
import { useAppShortcut, useShortcutScope } from "@/components/shortcut-provider";
import { Splitter } from "@/components/splitter";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/hooks/use-confirm";
import { formatRelative } from "@/lib/lab-format";
import { highlightCode, languageOf, type CodeLanguage, type PsTokenKind } from "@/lib/ps-highlight";
import { useUiStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { engine, session, useWorkspaceVersion, workspace } from "@/state/lab";

const IS_MAC = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const SAVE_KEY = IS_MAC ? "⌘↵" : "Ctrl+Enter";

const TOKEN_CLASS: Record<PsTokenKind, string | undefined> = {
  plain: undefined,
  comment: "ns-token-comment",
  string: "ns-token-string",
  variable: "ns-token-variable",
  keyword: "ns-token-keyword",
  function: "ns-token-function",
  number: "ns-token-number",
  operator: "ns-token-operator",
  punctuation: "ns-token-punctuation",
  boolean: "ns-token-boolean",
};

const NEW_SCRIPT = `<#
.SYNOPSIS
    Describe what this script does.
#>
[CmdletBinding()]
param(
    [string]$Identity = $env:USERNAME
)

Get-ADUser -Identity $Identity -Properties Department, Title, Enabled |
    Select-Object Name, SamAccountName, Department, Title, Enabled
`;

const NEW_PY = `"""
New script. Run it with F8, or in the console: python .\\script.py
"""
import northstar

graph = northstar.connect_graph(["User.Read.All"])
me = graph.get("/v1.0/me").json()
print(f"Signed in as {me['userPrincipalName']}")
`;

const NEW_TF = `# Terraform configuration. In the console: terraform init, then terraform plan.
terraform {
  required_providers {
    azurerm = {
      source  = "hashicorp/azurerm"
      version = "~> 4.0"
    }
  }
}

provider "azurerm" {
  features {}
}
`;

const NEW_BICEP = `// Bicep file. Preview it with:
// New-AzResourceGroupDeployment -ResourceGroupName rg-sandbox-uks -TemplateFile .\\file.bicep -WhatIf
param location string = resourceGroup().location
`;

function runnable(name: string) {
  return /\.(ps1|psm1|py|tf)$/i.test(name);
}

function CodeEditor({ value, onChange, label, textareaRef, language }: { value: string; onChange: (v: string) => void; label: string; textareaRef: React.RefObject<HTMLTextAreaElement | null>; language: CodeLanguage }) {
  const tokens = useMemo(() => highlightCode(value, language), [value, language]);
  const lineCount = value.split("\n").length;
  return (
    <div className="ns-mono relative min-h-0 flex-1 overflow-auto bg-card text-[13px] leading-5">
      <div className="flex min-h-full w-max min-w-full">
        <div aria-hidden="true" className="sticky left-0 z-[1] shrink-0 border-r bg-card py-3 pr-3 pl-3 text-right text-muted-foreground select-none">
          {Array.from({ length: lineCount }, (_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <pre aria-hidden="true" className="ns-editor-highlight pointer-events-none m-0 p-3 whitespace-pre text-foreground">
            {tokens.map((t, i) => (
              <span key={i} className={TOKEN_CLASS[t.kind]}>
                {t.text}
              </span>
            ))}
            {"\n"}
          </pre>
          <textarea
            ref={textareaRef}
            aria-label={label}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            wrap="off"
            className="ns-editor-input absolute inset-0 h-full w-full resize-none overflow-hidden bg-transparent p-3 whitespace-pre outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        </div>
      </div>
    </div>
  );
}

function FileNameDialog({ open, onOpenChange, title, confirmLabel, initial, onSubmit }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; confirmLabel: string; initial: string; onSubmit: (name: string) => string | null }) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    const problem = workspace.validName(clean) ?? onSubmit(clean);
    setError(problem);
    if (!problem) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Files live in C:\Lab, where the console can run them with .\name.ps1 or python .\name.py.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={id}>File name</Label>
            <Input id={id} value={name} onChange={(e) => setName(e.target.value)} className="ns-mono" autoComplete="off" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
            {error && (
              <p id={`${id}-error`} className="text-xs font-medium text-red-700 dark:text-red-400">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">{confirmLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TerminalPage() {
  useWorkspaceVersion();
  const files = workspace.list();
  const confirm = useConfirm();
  const [params] = useSearchParams();
  const requested = params.get("file");
  const [selectedName, setSelectedName] = useState<string | null>(() => files.find((f) => f.name.toLowerCase() === requested?.toLowerCase())?.name ?? files.find((f) => f.name === "Get-LockedOutUsers.ps1")?.name ?? files[0]?.name ?? null);
  const selected = files.find((f) => f.name.toLowerCase() === selectedName?.toLowerCase());
  const [draft, setDraft] = useState(selected?.content ?? "");
  const [baseline, setBaseline] = useState(selected?.content ?? "");
  const [dialog, setDialog] = useState<null | { kind: "new" } | { kind: "rename"; name: string }>(null);
  const [consoleWidth, setConsoleWidth] = useState(620);
  const [saveCount, setSaveCount] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scope = useShortcutScope("script-editor");
  const dirty = Boolean(selected) && draft !== baseline;

  // Follow changes made outside the editor (console Set-Content, another tab) unless there are unsaved edits.
  useEffect(() => {
    if (!selected) return;
    if (!dirty && selected.content !== baseline) {
      setDraft(selected.content);
      setBaseline(selected.content);
    }
  }, [selected, dirty, baseline]);

  const open = async (name: string) => {
    if (dirty && !(await confirm({ title: "Discard unsaved changes?", description: `Your edits to ${selected?.name} haven't been saved.`, confirmLabel: "Discard changes", destructive: true }))) return;
    const content = workspace.read(name) ?? "";
    setSelectedName(name);
    setDraft(content);
    setBaseline(content);
  };

  const save = (): boolean => {
    if (!selected) return false;
    const result = workspace.write(selected.name, draft);
    if (!result.ok) {
      toast.error(`${selected.name} wasn't saved: ${result.error}`);
      return false;
    }
    setBaseline(draft);
    setSaveCount((n) => n + 1);
    return true;
  };

  const run = () => {
    if (!selected) return;
    const area = textareaRef.current;
    const selection = area && area.selectionStart !== area.selectionEnd ? draft.slice(area.selectionStart, area.selectionEnd) : "";
    if (selection.trim()) {
      if (/\.py$/i.test(selected.name)) session.run(`python -c '${selection.replace(/'/g, "''")}'`, { label: "python -c <selection>" });
      else session.run(selection);
      return;
    }
    if (/\.bicep$/i.test(selected.name)) {
      toast.info(`Deploy ${selected.name} with New-AzResourceGroupDeployment -TemplateFile .\\${selected.name}, or from Azure > Deployments.`);
      return;
    }
    if (!runnable(selected.name)) {
      toast.error("Only .ps1 and .py scripts, .psm1 modules and Terraform (.tf) files run. Select lines to run them directly.");
      return;
    }
    if (dirty && !save()) return;
    session.runFile(selected.name);
  };

  useAppShortcut("mod+enter", () => void save(), { scope, enableOnFormTags: true, description: "Save the file" });
  useAppShortcut("f8", run, { scope, enableOnFormTags: true, description: "Run the selection or the file" });

  const remove = async (name: string) => {
    if (!(await confirm({ title: `Delete ${name}?`, description: "The file is removed from C:\\Lab in this browser.", confirmLabel: "Delete", destructive: true }))) return;
    workspace.remove(name);
    useUiStore.getState().announce(`Deleted ${name}.`);
    if (selected?.name === name) {
      const next = workspace.list()[0];
      setSelectedName(next?.name ?? null);
      setDraft(next?.content ?? "");
      setBaseline(next?.content ?? "");
    }
  };

  const nowMs = engine.now();

  return (
    <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
      <section aria-labelledby="terminal-title" className="flex min-h-[32rem] min-w-0 flex-1 flex-col md:flex-row xl:min-h-0">
        <div className="border-b p-3 md:w-56 md:shrink-0 md:overflow-y-auto md:border-r md:border-b-0">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h1 id="terminal-title" className="text-xl font-semibold">
              Terminal
            </h1>
          </div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 id="files-title" className="ns-mono text-sm font-semibold">
              C:\Lab
            </h2>
            <Button size="sm" variant="outline" className="h-7" onClick={() => setDialog({ kind: "new" })}>
              <FilePlusIcon aria-hidden="true" />
              New file
            </Button>
          </div>
          {files.length === 0 ? (
            <EmptyState
              icon={FileCodeIcon}
              title="C:\Lab is empty"
              className="py-8"
              action={
                <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "new" })}>
                  New file
                </Button>
              }
            />
          ) : (
            <ul aria-labelledby="files-title" className="space-y-px">
              {files.map((f) => {
                const current = f.name === selected?.name;
                const Icon = runnable(f.name) ? FileCodeIcon : FileTextIcon;
                return (
                  <li key={f.name} className="flex items-start gap-1">
                    <button
                      type="button"
                      aria-current={current ? "true" : undefined}
                      onClick={() => void open(f.name)}
                      className={cn(
                        "flex min-w-0 flex-1 items-start gap-1.5 rounded px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        current ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                      )}
                    >
                      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      <span className="ns-mono min-w-0 text-xs break-all">{f.name}</span>
                    </button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" className="h-7 px-1.5 text-xs" aria-label={`File actions for ${f.name}`}>
                          …
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setDialog({ kind: "rename", name: f.name })}>Rename</DropdownMenuItem>
                        <DropdownMenuItem variant="destructive" onSelect={() => void remove(f.name)}>
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div {...scope.bindings} className="flex min-h-[24rem] min-w-0 flex-1 flex-col md:min-h-0">
          {selected ? (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
                <p className="ns-mono min-w-0 text-sm font-medium break-all">{selected.name}</p>
                <span className="text-xs">{dirty ? "Unsaved changes" : `Saved ${formatRelative(selected.modified, nowMs)}`}</span>
                <span className="ml-auto flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={!dirty} onClick={() => void save()}>
                    <SaveIcon aria-hidden="true" />
                    Save
                    <Kbd>{SAVE_KEY}</Kbd>
                  </Button>
                  <Button size="sm" onClick={run}>
                    <PlayIcon aria-hidden="true" />
                    {runnable(selected.name) ? "Run" : "Run selection"}
                    <Kbd className="bg-primary-foreground/20 text-primary-foreground">F8</Kbd>
                  </Button>
                </span>
              </div>
              <CodeEditor value={draft} onChange={setDraft} label={`Edit ${selected.name}`} textareaRef={textareaRef} language={languageOf(selected.name)} />
              <LiveStatus>{saveCount > 0 ? `Saved ${selected.name}. Save ${saveCount} completed.` : ""}</LiveStatus>
            </>
          ) : (
            <EmptyState
              icon={FileCodeIcon}
              title="No file open"
              action={
                <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "new" })}>
                  New file
                </Button>
              }
            />
          )}
        </div>
      </section>
      <Splitter orientation="vertical" value={consoleWidth} min={360} max={1100} onChange={setConsoleWidth} label="Resize console" controls="terminal-console" className="hidden xl:block" />
      <section
        id="terminal-console"
        aria-labelledby="terminal-console-title"
        className="flex h-[70vh] min-w-0 shrink-0 flex-col xl:h-auto xl:w-[var(--console-w)]"
        style={{ "--console-w": `${consoleWidth}px` } as CSSProperties}
      >
        <ConsolePanel variant="page" titleId="terminal-console-title" />
      </section>

      {dialog?.kind === "new" && (
        <FileNameDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title="New file"
          confirmLabel="Create file"
          initial="New-Script.ps1"
          onSubmit={(name) => {
            if (workspace.exists(name)) return `${name} already exists.`;
            const content = /\.ps1$/i.test(name) ? NEW_SCRIPT : /\.py$/i.test(name) ? NEW_PY : /\.tf$/i.test(name) ? NEW_TF : /\.bicep$/i.test(name) ? NEW_BICEP : "";
            const result = workspace.write(name, content);
            if (!result.ok) return result.error;
            setSelectedName(name);
            setDraft(content);
            setBaseline(content);
            useUiStore.getState().announce(`Created ${name}.`);
            return null;
          }}
        />
      )}
      {dialog?.kind === "rename" && (
        <FileNameDialog
          open
          onOpenChange={(o) => !o && setDialog(null)}
          title={`Rename ${dialog.name}`}
          confirmLabel="Rename"
          initial={dialog.name}
          onSubmit={(name) => {
            const result = workspace.rename(dialog.name, name);
            if (!result.ok) return result.error;
            if (selected?.name === dialog.name) setSelectedName(name);
            useUiStore.getState().announce(`Renamed ${dialog.name} to ${name}.`);
            return null;
          }}
        />
      )}
    </div>
  );
}
