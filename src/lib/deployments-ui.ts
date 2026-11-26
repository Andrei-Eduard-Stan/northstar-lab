// Helpers for Azure > Deployments: template parameters typed into the form,
// the Terraform buttons, and colouring of plan and what-if output.

export interface OutputLine {
  text: string;
  error?: boolean;
}

/** "name=value" lines; numbers and booleans are typed, everything else is a string. */
export function parseParams(text: string): { values: Record<string, unknown> } | { error: string } {
  const values: Record<string, unknown> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const i = line.indexOf("=");
    if (i <= 0) return { error: `"${line}" isn't name=value.` };
    const name = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    values[name] = /^-?\d+$/.test(v) ? Number(v) : v === "true" || v === "false" ? v === "true" : v.replace(/^'(.*)'$/, "$1");
  }
  return { values };
}

export const TF_ACTIONS = [
  { key: "init", label: "Init", args: ["init"], confirm: null },
  { key: "validate", label: "Validate", args: ["validate"], confirm: null },
  { key: "plan", label: "Plan", args: ["plan"], confirm: null },
  { key: "apply", label: "Apply", args: ["apply", "-auto-approve"], confirm: { title: "Apply the Terraform configuration?", description: "Terraform creates, changes or deletes resources in the lab subscription to match the .tf files in C:\\Lab. Run Plan first to see exactly what it will do." } },
  { key: "destroy", label: "Destroy", args: ["destroy", "-auto-approve"], confirm: { title: "Destroy everything Terraform manages?", description: "Every resource recorded in C:\\Lab\\terraform.tfstate is deleted from the lab subscription." } },
] as const;

/** Colour for a line of plan or what-if output. */
export function lineTone(text: string): "plain" | "add" | "change" | "remove" | "error" | "muted" {
  const t = text.trimStart();
  if (/^(╷|│|╵)/.test(t)) return "error";
  if (/^-\/\+ /.test(t)) return "change";
  if (/^\+ /.test(t) || /Creation complete|Apply complete|Successfully|Success!/.test(t)) return "add";
  if (/^~ /.test(t) || /Modifications complete/.test(t)) return "change";
  if (/^- /.test(t) || /Destruction complete|Destroy complete/.test(t)) return "remove";
  if (/^(= |# \(|Refreshing state)/.test(t) || /: Refreshing state\.\.\./.test(t)) return "muted";
  return "plain";
}
