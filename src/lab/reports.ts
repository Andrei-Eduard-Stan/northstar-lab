// Built-in reports over the shared world: what an IT team would export every
// week. Each is a table (columns and rows), a few headline figures and an
// optional breakdown for a chart; any of them exports to CSV.

import { accountState } from "./directory";
import { transitiveGroups } from "./directory";
import { cloudActor, directoryRolesOf, entraAuthorize, skuCounts } from "./entra";
import { appStatuses, complianceOf, intuneAuthorize, managedComputers, primaryUser, updateStatus } from "./endpoints";
import { personaAccount, type PersonaId } from "./permissions";
import { devicesOf } from "./jml";
import type { World } from "./types";
import { MS_PER_DAY } from "./util";

export type ReportCell = string | number | boolean | null;

export interface ReportFigure {
  label: string;
  value: string | number;
  tone?: "success" | "warning" | "danger" | "info" | "neutral";
}

export interface Report {
  id: string;
  title: string;
  description: string;
  columns: string[];
  rows: Record<string, ReportCell>[];
  figures: ReportFigure[];
  breakdown?: { label: string; value: number }[];
}

/** What reading the report's data needs: AD (any enabled account), Intune device read, Entra sign-in logs, or an Entra admin role. */
export type ReportSource = "directory" | "intune" | "signins" | "entra-admin";

export interface ReportDefinition {
  id: string;
  title: string;
  area: "Identity" | "Devices" | "Security" | "Licensing";
  source: ReportSource;
  build(world: World, nowMs: number): Report;
}

/** Whether a persona can read a report's data, with the reason when it can't. */
export function reportAccess(world: World, personaId: PersonaId, def: ReportDefinition): { allowed: boolean; reason: string } {
  const account = personaAccount(world, personaId);
  if (!account || !account.enabled) return { allowed: false, reason: "The persona's account is disabled, so it can't read the directory." };
  if (def.source === "directory") return { allowed: true, reason: "Any enabled domain account can read Active Directory." };
  const me = cloudActor(world, personaId);
  if (!me || me.deletedAt) return { allowed: false, reason: "The persona has no Microsoft Entra ID account." };
  if (!me.accountEnabled) return { allowed: false, reason: "The persona's cloud account is disabled." };
  if (def.source === "intune") {
    const r = intuneAuthorize(world, me.id, "devices.read");
    return r.allowed ? r : { allowed: false, reason: `Reading Intune devices needs an Intune role. ${r.reason}` };
  }
  if (def.source === "signins") {
    return entraAuthorize(world.entra, me.id, "logs.read");
  }
  return directoryRolesOf(world.entra, me.id).length > 0 ? { allowed: true, reason: "Entra admin role" } : { allowed: false, reason: "Reading licence usage needs an Entra admin role, for example Global Reader or License Administrator." };
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function count<T>(items: T[], key: (item: T) => string): { label: string; value: number }[] {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
}

const PRIVILEGED_AD = ["Domain Admins", "Enterprise Admins", "Schema Admins", "Administrators", "Directory-Admins", "Infrastructure-Admins"];
const PRIVILEGED_ENTRA = ["Global Administrator", "Privileged Role Administrator", "User Administrator", "Security Administrator", "Conditional Access Administrator", "Hybrid Identity Administrator", "Intune Administrator", "Application Administrator"];

export const REPORTS: ReportDefinition[] = [
  {
    id: "device-compliance",
    title: "Device compliance",
    area: "Devices",
    source: "intune",
    build(world) {
      const devices = managedComputers(world);
      const rows = devices
        .map((c) => ({ c, comp: complianceOf(world, c) }))
        .filter((x) => x.comp.state !== "Compliant")
        .map(({ c, comp }) => {
          const u = primaryUser(world, c);
          return { Device: c.cn, User: u?.displayName ?? "", Department: u?.department ?? "", State: comp.state, Reasons: comp.reasons.join("; "), "Last check-in": world.endpoints.devices[c.id]?.lastCheckIn ?? "" };
        });
      const states = count(devices, (c) => complianceOf(world, c).state);
      return {
        id: this.id,
        title: this.title,
        description: "Managed devices Intune reports as not compliant, with the failing settings. Conditional Access uses this state.",
        columns: ["Device", "User", "Department", "State", "Reasons", "Last check-in"],
        rows,
        figures: [
          { label: "Managed devices", value: devices.length, tone: "info" },
          { label: "Not compliant", value: rows.length, tone: rows.length ? "danger" : "success" },
          { label: "Compliance rate", value: devices.length ? `${Math.round(((devices.length - rows.length) / devices.length) * 100)}%` : "n/a", tone: rows.length ? "warning" : "success" },
        ],
        breakdown: states,
      };
    },
  },
  {
    id: "app-deployment",
    title: "App deployment",
    area: "Devices",
    source: "intune",
    build(world) {
      const devices = managedComputers(world);
      const per = world.endpoints.apps.map((app) => {
        const s = devices.flatMap((c) => appStatuses(world, c).filter((a) => a.app.id === app.id).map((a) => ({ c, a })));
        return { app, installed: s.filter((x) => x.a.state === "Installed").length, failed: s.filter((x) => x.a.state === "Failed"), pending: s.filter((x) => x.a.state === "Pending").length };
      });
      const rows = per.flatMap((p) => p.failed.map(({ c, a }) => ({ App: p.app.name, Device: c.cn, User: primaryUser(world, c)?.displayName ?? "", Error: a.error ?? "", Detail: a.detail ?? "", "Last attempt": a.at ?? "" })));
      return {
        id: this.id,
        title: this.title,
        description: "Failed app installs by device, with the error code.",
        columns: ["App", "Device", "User", "Error", "Detail", "Last attempt"],
        rows,
        figures: [
          { label: "Apps", value: world.endpoints.apps.length, tone: "info" },
          { label: "Failed installs", value: rows.length, tone: rows.length ? "danger" : "success" },
          { label: "Pending installs", value: per.reduce((n, p) => n + p.pending, 0), tone: "neutral" },
        ],
        breakdown: per.map((p) => ({ label: p.app.name, value: p.failed.length })).filter((b) => b.value > 0),
      };
    },
  },
  {
    id: "windows-updates",
    title: "Windows update status",
    area: "Devices",
    source: "intune",
    build(world, nowMs) {
      const devices = managedComputers(world).map((c) => ({ c, u: updateStatus(world, c, nowMs) }));
      const rows = devices.filter((x) => x.u.state !== "Up to date" && x.u.state !== "Deferred").map(({ c, u }) => ({ Device: c.cn, User: primaryUser(world, c)?.displayName ?? "", Release: u.release, Build: `10.0.${u.build}`, State: u.state, Detail: u.detail }));
      return {
        id: this.id,
        title: this.title,
        description: "Devices that need a restart to finish an update, or a feature update because their release is out of servicing.",
        columns: ["Device", "User", "Release", "Build", "State", "Detail"],
        rows,
        figures: [
          { label: "Out of servicing", value: rows.filter((r) => r.State === "End of servicing").length, tone: rows.some((r) => r.State === "End of servicing") ? "danger" : "success" },
          { label: "Restart required", value: rows.filter((r) => r.State === "Restart required").length, tone: rows.some((r) => r.State === "Restart required") ? "warning" : "success" },
        ],
        breakdown: count(devices, (x) => x.u.state),
      };
    },
  },
  {
    id: "stale-accounts",
    title: "Stale accounts",
    area: "Identity",
    source: "directory",
    build(world, nowMs) {
      const cutoff = nowMs - 90 * MS_PER_DAY;
      const rows = Object.values(world.users)
        .filter((u) => u.enabled && u.accountType === "person" && (!u.lastLogon || Date.parse(u.lastLogon) < cutoff))
        .sort((a, b) => (a.lastLogon ?? "").localeCompare(b.lastLogon ?? ""))
        .map((u) => ({ Name: u.displayName ?? u.cn, Account: u.sam, Department: u.department ?? "", "Last sign-in": u.lastLogon ? day(Date.parse(u.lastLogon)) : "Never", "Days since": u.lastLogon ? Math.floor((nowMs - Date.parse(u.lastLogon)) / MS_PER_DAY) : null }));
      return {
        id: this.id,
        title: this.title,
        description: "Enabled user accounts with no sign-in for 90 days. Usually leavers that were missed: check with HR, then disable.",
        columns: ["Name", "Account", "Department", "Last sign-in", "Days since"],
        rows,
        figures: [{ label: "Stale accounts", value: rows.length, tone: rows.length ? "warning" : "success" }],
        breakdown: count(rows, (r) => String(r.Department || "None")),
      };
    },
  },
  {
    id: "password-expiry",
    title: "Password expiry",
    area: "Identity",
    source: "directory",
    build(world, nowMs) {
      const max = world.policy.maxAgeDays * MS_PER_DAY;
      const rows = Object.values(world.users)
        .filter((u) => u.enabled && u.accountType === "person" && !u.passwordNeverExpires && u.pwdLastSet)
        .map((u) => ({ u, expires: Date.parse(u.pwdLastSet as string) + max }))
        .filter((x) => x.expires - nowMs < 14 * MS_PER_DAY)
        .sort((a, b) => a.expires - b.expires)
        .map(({ u, expires }) => ({ Name: u.displayName ?? u.cn, Account: u.sam, Department: u.department ?? "", Expires: day(expires), Status: expires < nowMs ? "Expired" : `In ${Math.ceil((expires - nowMs) / MS_PER_DAY)} days`, "Locked out": accountState(world, u, nowMs).lockedOut }));
      return {
        id: this.id,
        title: this.title,
        description: `Passwords that expired or expire within 14 days (the domain's maximum age is ${world.policy.maxAgeDays} days). Send reminders before Monday-morning lockouts.`,
        columns: ["Name", "Account", "Department", "Expires", "Status", "Locked out"],
        rows,
        figures: [
          { label: "Expired", value: rows.filter((r) => r.Status === "Expired").length, tone: rows.some((r) => r.Status === "Expired") ? "danger" : "success" },
          { label: "Expiring in 14 days", value: rows.filter((r) => r.Status !== "Expired").length, tone: rows.some((r) => r.Status !== "Expired") ? "warning" : "success" },
        ],
      };
    },
  },
  {
    id: "privileged-access",
    title: "Privileged access",
    area: "Security",
    source: "entra-admin",
    build(world) {
      const rows: Record<string, ReportCell>[] = [];
      for (const u of Object.values(world.users)) {
        for (const g of transitiveGroups(world, u.id)) {
          if (!PRIVILEGED_AD.includes(g.group.sam)) continue;
          rows.push({ Account: u.sam, Name: u.displayName ?? u.cn, Where: "Active Directory", Privilege: g.group.sam, Via: g.path.length > 1 ? g.path.map((id) => world.groups[id]?.sam ?? id).join(" > ") : "Direct", Enabled: u.enabled });
        }
      }
      for (const cu of Object.values(world.entra.users)) {
        if (cu.deletedAt) continue;
        for (const role of directoryRolesOf(world.entra, cu.id)) {
          if (!PRIVILEGED_ENTRA.includes(role)) continue;
          rows.push({ Account: cu.userPrincipalName, Name: cu.displayName, Where: "Entra ID", Privilege: role, Via: "Role assignment", Enabled: cu.accountEnabled });
        }
      }
      return {
        id: this.id,
        title: this.title,
        description: "Who holds administrative groups in Active Directory and privileged roles in Entra ID. Review it monthly; standing admin access should be the exception.",
        columns: ["Account", "Name", "Where", "Privilege", "Via", "Enabled"],
        rows,
        figures: [
          { label: "AD assignments", value: rows.filter((r) => r.Where === "Active Directory").length, tone: "info" },
          { label: "Entra assignments", value: rows.filter((r) => r.Where === "Entra ID").length, tone: "info" },
          { label: "Disabled accounts still privileged", value: rows.filter((r) => r.Enabled === false).length, tone: rows.some((r) => r.Enabled === false) ? "danger" : "success" },
        ],
        breakdown: count(rows, (r) => String(r.Privilege)),
      };
    },
  },
  {
    id: "sign-in-failures",
    title: "Sign-in failures",
    area: "Security",
    source: "signins",
    build(world, nowMs) {
      const since = nowMs - MS_PER_DAY;
      const failures = world.entra.signIns.filter((s) => s.status !== "Success" && Date.parse(s.at) >= since);
      const rows = failures
        .slice()
        .reverse()
        .map((s) => ({ Time: s.at, User: s.userPrincipalName, App: world.entra.apps.find((a) => a.key === s.app)?.name ?? s.app, Location: s.location, Error: s.errorCode ? `AADSTS${s.errorCode}` : "", Reason: s.failureReason ?? "" }));
      return {
        id: this.id,
        title: this.title,
        description: "Failed cloud sign-ins in the last 24 hours of lab time, newest first.",
        columns: ["Time", "User", "App", "Location", "Error", "Reason"],
        rows,
        figures: [
          { label: "Failures (24 h)", value: rows.length, tone: rows.length ? "warning" : "success" },
          { label: "Users affected", value: new Set(rows.map((r) => r.User)).size, tone: "info" },
        ],
        breakdown: count(rows, (r) => String(r.Error || "Other")),
      };
    },
  },
  {
    id: "licences",
    title: "Licence usage",
    area: "Licensing",
    source: "entra-admin",
    build(world) {
      const rows = world.entra.skus.map((s) => {
        const u = skuCounts(world.entra, s);
        return { Product: s.name, SKU: s.skuPartNumber, Seats: s.seats, Assigned: u.assigned, Available: u.available, "In error": u.errors };
      });
      return {
        id: this.id,
        title: this.title,
        description: "Seats bought, assigned and left per product. Errors are assignments that couldn't get a seat.",
        columns: ["Product", "SKU", "Seats", "Assigned", "Available", "In error"],
        rows,
        figures: rows.map((r) => ({ label: String(r.Product), value: `${r.Assigned}/${r.Seats}`, tone: Number(r["In error"]) > 0 ? "danger" : Number(r.Available) < 5 ? "warning" : "success" })),
        breakdown: rows.map((r) => ({ label: String(r.SKU), value: Number(r.Assigned) })),
      };
    },
  },
  {
    id: "leaver-hygiene",
    title: "Leaver hygiene",
    area: "Security",
    source: "directory",
    build(world) {
      const rows = Object.values(world.users)
        .filter((u) => u.accountType === "person" && !u.enabled)
        .map((u) => ({ u, groups: transitiveGroups(world, u.id).filter((g) => g.path.length === 1 && g.group.sam !== "Domain Users").map((g) => g.group.sam), devices: devicesOf(world, u.id).map((c) => c.cn) }))
        .filter((x) => x.groups.length || x.devices.length)
        .map(({ u, groups, devices }) => ({ Name: u.displayName ?? u.cn, Account: u.sam, OU: world.containers[u.parentId]?.name ?? u.parentId, "Groups left": groups.join(", "), "Devices still assigned": devices.join(", ") }));
      return {
        id: this.id,
        title: this.title,
        description: "Disabled accounts that still have group memberships or devices: access and hardware the leaver process didn't recover.",
        columns: ["Name", "Account", "OU", "Groups left", "Devices still assigned"],
        rows,
        figures: [{ label: "Leavers to tidy", value: rows.length, tone: rows.length ? "warning" : "success" }],
      };
    },
  },
];

export function reportById(id: string): ReportDefinition | undefined {
  return REPORTS.find((r) => r.id === id);
}

function csvCell(value: ReportCell): string {
  const text = value === null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function reportCsv(report: Report): string {
  return [report.columns.map(csvCell).join(","), ...report.rows.map((r) => report.columns.map((c) => csvCell(r[c] ?? null)).join(","))].join("\n") + "\n";
}
