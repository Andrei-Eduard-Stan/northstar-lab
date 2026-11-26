// Regenerates docs/COMMAND_REFERENCE.md from the command definitions the
// interpreter actually registers:  bun tools/generate-command-reference.ts
import { writeFileSync } from "node:fs";
import { CORE_ALIASES } from "../src/ps/commands/core";
import type { CommandDef } from "../src/ps/runtime";
import { ALL_COMMANDS } from "../src/ps/session";

const KIND_TITLE: Record<CommandDef["kind"], string> = {
  Language: "PowerShell language and utility cmdlets (interpreter built-ins)",
  Workspace: "C:\\Lab workspace cmdlets (virtual file system in browser storage)",
  Simulated: "Simulated enterprise cmdlets (act on the Northstar lab model)",
};

function paramText(def: CommandDef): string {
  const parts = def.params.map((p) => {
    let text = `-${p.name}`;
    if (p.type !== "switch") text += ` <${p.type}>`;
    if (p.validateSet) text += ` {${p.validateSet.join(", ")}}`;
    if (p.mandatory) text = `**${text}**`;
    return text;
  });
  if (def.supportsShouldProcess) parts.push("-WhatIf", "-Confirm");
  return parts.join(" ").replace(/\|/g, "\\|") || "(none)";
}

const lines: string[] = [
  "# Command reference",
  "",
  "Generated from the interpreter's command table by `bun tools/generate-command-reference.ts`. Do not edit by hand.",
  "",
  "Northstar Labs runs a **PowerShell language subset in its own TypeScript interpreter**, inside the browser. It is not Microsoft PowerShell and does not load Microsoft modules.",
  "",
  "- **Language** commands are interpreter built-ins that behave like their PowerShell 7 namesakes for the parameters listed.",
  "- **Workspace** commands read and write the virtual `C:\\Lab` folder kept in browser storage. Nothing outside `C:\\Lab` exists.",
  "- **Simulated** commands mirror the names, parameters, output shape and common errors of the ActiveDirectory and SmbShare modules, but act on the lab's simulated directory. Lab-only commands (`*-Lab*`) have no Microsoft equivalent.",
  "",
  "Every command also accepts the common parameters `-ErrorAction`, `-ErrorVariable`, `-OutVariable`, `-Verbose` and `-WarningAction`. Parameters in **bold** are mandatory within their parameter set (so `-Identity` and `-Filter` are alternatives, not both required). In the console, `Get-Help <name> -Examples` shows the examples below.",
  "",
];

for (const kind of ["Language", "Workspace", "Simulated"] as const) {
  const defs = ALL_COMMANDS.filter((d) => d.kind === kind).sort((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name));
  lines.push(`## ${KIND_TITLE[kind]} (${defs.length})`, "");
  lines.push("| Command | Module | Synopsis | Parameters |", "| --- | --- | --- | --- |");
  for (const d of defs) lines.push(`| \`${d.name}\` | ${d.module} | ${d.synopsis.replace(/\|/g, "\\|")} | ${paramText(d)} |`);
  lines.push("");
}

lines.push("## Examples", "");
for (const d of ALL_COMMANDS.filter((x) => x.examples?.length).sort((a, b) => a.name.localeCompare(b.name))) {
  lines.push(`### ${d.name}`, "");
  for (const e of d.examples ?? []) lines.push("```powershell", e.code, "```", "", e.remarks, "");
}

lines.push("## Aliases", "", "| Alias | Command |", "| --- | --- |");
for (const [alias, target] of Object.entries(CORE_ALIASES).sort(([a], [b]) => a.localeCompare(b))) lines.push(`| \`${alias.replace(/\|/g, "\\|")}\` | \`${target}\` |`);
lines.push("");

writeFileSync(new URL("../docs/COMMAND_REFERENCE.md", import.meta.url), lines.join("\n"));
console.log(`Wrote ${ALL_COMMANDS.length} commands and ${Object.keys(CORE_ALIASES).length} aliases.`);
