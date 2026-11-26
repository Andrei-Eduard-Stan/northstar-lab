// The HKLM: registry drive for the item cmdlets (Get-ChildItem, Get-Item,
// Test-Path, New-Item) and the *-ItemProperty cmdlets. It reads the
// simulated registry of the computer the command runs on: Windows' own keys,
// installed apps, values written by Intune profiles and local changes.

import { normKey, registryKeys, registryView, type RegValueView } from "../lab/endpoints";
import { computerByName } from "../lab/infra";
import type { ComputerObject, World } from "../lab/types";
import { hasWildcard, wildcardMatch } from "../lab/util";
import type { CmdContext } from "./runtime";
import { PSObject } from "./values";

export function isRegistryPath(path: string): boolean {
  return /^\s*(?:Registry::)?(?:HKLM:|HKEY_LOCAL_MACHINE)(?:[\\/]|$)/i.test(path);
}

/** "HKLM:\SOFTWARE\X" -> "HKLM\SOFTWARE\X". */
export function registryKeyOf(path: string): string {
  return normKey(path).replace(/\\+$/, "");
}

export function fullKeyName(key: string): string {
  return `HKEY_LOCAL_MACHINE${key.slice(4)}`;
}

export function hereComputer(ctx: CmdContext): ComputerObject {
  const c = computerByName(ctx.rt.engine.world, ctx.rt.computer);
  if (!c) return ctx.terminate(ctx.error(`The computer ${ctx.rt.computer} no longer exists in the lab.`, { category: "ObjectNotFound", errorId: "ComputerNotFound" }));
  return c;
}

function parentOf(key: string): string {
  const i = key.lastIndexOf("\\");
  return i > 0 ? key.slice(0, i) : "";
}

export function findKey(world: World, c: ComputerObject, key: string): string | undefined {
  const k = key.toLowerCase();
  return registryKeys(world, c).find((x) => x.toLowerCase() === k);
}

export function valuesOf(world: World, c: ComputerObject, key: string): RegValueView[] {
  const k = key.toLowerCase();
  return registryView(world, c).filter((v) => v.key.toLowerCase() === k);
}

export function keyObject(world: World, c: ComputerObject, key: string): PSObject {
  const values = valuesOf(world, c, key);
  const lower = key.toLowerCase();
  const subKeys = registryKeys(world, c).filter((k) => parentOf(k).toLowerCase() === lower);
  const full = fullKeyName(key);
  return PSObject.from(
    {
      Name: full,
      PSChildName: key.split("\\").at(-1) ?? key,
      Property: values.map((v) => `${v.name} : ${String(v.value)}`),
      SubKeyCount: subKeys.length,
      ValueCount: values.length,
      PSPath: `Microsoft.PowerShell.Core\\Registry::${full}`,
      PSParentPath: `Microsoft.PowerShell.Core\\Registry::${fullKeyName(parentOf(key) || "HKLM")}`,
      PSComputerName: c.cn,
    },
    ["Microsoft.Win32.RegistryKey"],
    { display: ["PSChildName", "Property"], view: "table", toStringValue: full },
  );
}

/** Get-ItemProperty output: one property per value, plus the PS* provider properties. */
export function propertyObject(c: ComputerObject, key: string, values: RegValueView[]): PSObject {
  const full = fullKeyName(key);
  const record: Record<string, unknown> = {};
  for (const v of values) record[v.name] = v.value;
  Object.assign(record, {
    PSPath: `Microsoft.PowerShell.Core\\Registry::${full}`,
    PSParentPath: `Microsoft.PowerShell.Core\\Registry::${fullKeyName(parentOf(key) || "HKLM")}`,
    PSChildName: key.split("\\").at(-1) ?? key,
    PSDrive: "HKLM",
    PSProvider: "Microsoft.PowerShell.Core\\Registry",
  });
  void c;
  return PSObject.from(record, ["System.Management.Automation.PSCustomObject"], { view: "list" });
}

function notFound(ctx: CmdContext, path: string): void {
  ctx.writeError(ctx.error(`Cannot find path '${path}' because it does not exist.`, { category: "ObjectNotFound", errorId: "PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand", target: path }));
}

/** Resolve a registry path that may end in a wildcard to existing keys. */
export function matchKeys(world: World, c: ComputerObject, path: string): string[] {
  const key = registryKeyOf(path);
  if (!hasWildcard(key)) {
    const found = findKey(world, c, key);
    return found ? [found] : [];
  }
  const parent = parentOf(key);
  const leaf = key.slice(parent.length + 1);
  return registryKeys(world, c).filter((k) => parentOf(k).toLowerCase() === parent.toLowerCase() && wildcardMatch(k.split("\\").at(-1) ?? "", leaf));
}

export function registryChildren(ctx: CmdContext, path: string, recurse: boolean, namesOnly: boolean): void {
  const world = ctx.rt.engine.world;
  const c = hereComputer(ctx);
  const keys = matchKeys(world, c, path);
  if (!keys.length) {
    notFound(ctx, path);
    return;
  }
  const all = registryKeys(world, c);
  for (const key of keys) {
    const lower = key.toLowerCase();
    const children = all.filter((k) => (recurse ? k.toLowerCase().startsWith(`${lower}\\`) : parentOf(k).toLowerCase() === lower)).sort((a, b) => a.localeCompare(b));
    for (const child of children) ctx.emit(namesOnly ? child.slice(key.length + 1) : keyObject(world, c, child));
  }
}

export function registryItem(ctx: CmdContext, path: string): void {
  const world = ctx.rt.engine.world;
  const c = hereComputer(ctx);
  const keys = matchKeys(world, c, path);
  if (!keys.length) notFound(ctx, path);
  for (const key of keys) ctx.emit(keyObject(world, c, key));
}

export function registryExists(ctx: CmdContext, path: string): boolean {
  return matchKeys(ctx.rt.engine.world, hereComputer(ctx), path).length > 0;
}
