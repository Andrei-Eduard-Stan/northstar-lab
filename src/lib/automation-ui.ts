// Labels and tones for the Automation and Reports pages (kept out of component files).

import type { HrEvent, JmlStep } from "@/lab/types";
import type { Tone } from "@/lib/tone";

export const JML = { source: "JML assistant" } as const;
/** Task Scheduler on NS-ADM01, opened from the Automation page. */
export const TASKS = { source: "Infrastructure" } as const;

export const HR_STATUS_TONE: Record<HrEvent["status"], Tone> = { Pending: "info", Completed: "success", "Needs attention": "warning" };
export const STEP_TONE: Record<JmlStep["status"], Tone> = { Done: "success", Failed: "danger", Skipped: "neutral", "Would run": "info", "Would fail": "danger" };
export const KIND_LABEL: Record<HrEvent["kind"], string> = { joiner: "Joiner", mover: "Mover", leaver: "Leaver" };

export const TOOLKIT_MODULE = "ITToolkit.psm1";
export const TOOLKIT_LOG = "ITToolkit.log";

export interface ModuleFunction {
  name: string;
  synopsis: string;
  example: string | null;
  exported: boolean;
  /** Not one of the functions the module shipped with. */
  custom: boolean;
}

function helpSection(help: string, keyword: string): string | null {
  const m = new RegExp(`^\\s*\\.${keyword}\\b[^\\n]*\\n([\\s\\S]*?)(?=^\\s*\\.[A-Z]+\\b|$(?![\\s\\S]))`, "im").exec(help);
  if (!m) return null;
  const lines = m[1].split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (out.length) break;
      continue;
    }
    out.push(line.trim());
  }
  return out.join("\n") || null;
}

function exportedPatterns(source: string): RegExp[] | null {
  const m = /^\s*Export-ModuleMember\s+(?:-Function\s+)?([^\r\n#]+)/im.exec(source);
  if (!m) return null;
  return m[1]
    .split(",")
    .map((x) => x.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean)
    .map((x) => new RegExp(`^${x.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i"));
}

function parseFunctions(source: string): Omit<ModuleFunction, "custom">[] {
  const re = /^\s*function\s+([A-Za-z][\w-]*)\s*(?:\([^)]*\))?\s*\{/gim;
  const found: { name: string; index: number }[] = [];
  for (let m = re.exec(source); m; m = re.exec(source)) found.push({ name: m[1], index: m.index });
  const patterns = exportedPatterns(source);
  return found.map((f, i) => {
    const body = source.slice(f.index, found[i + 1]?.index ?? source.length);
    const help = /<#([\s\S]*?)#>/.exec(body)?.[1] ?? "";
    return {
      name: f.name,
      synopsis: (helpSection(help, "SYNOPSIS") ?? "").replace(/\s*\n\s*/g, " "),
      example: helpSection(help, "EXAMPLE"),
      exported: patterns ? patterns.some((p) => p.test(f.name)) : true,
    };
  });
}

let shipped: Set<string> | null = null;

/** The functions in a module's source, from its comment-based help and Export-ModuleMember. */
export function moduleFunctions(source: string, shippedSource?: string): ModuleFunction[] {
  if (shippedSource !== undefined && !shipped) shipped = new Set(parseFunctions(shippedSource).map((f) => f.name.toLowerCase()));
  return parseFunctions(source).map((f) => ({ ...f, custom: shipped ? !shipped.has(f.name.toLowerCase()) : false }));
}
