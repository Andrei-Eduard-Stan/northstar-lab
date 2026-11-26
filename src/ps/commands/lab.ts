// Lab and SMB commands: simulated sign-in and share-access evaluation, the
// file server's shares and ACLs, tickets and the audit log.

import { findShareByPath, principalName, shareUnc } from "../../lab/access";
import { dnOf, resolveIdentity, transitiveGroups } from "../../lab/directory";
import { LabError } from "../../lab/engine";
import type { AceEntry, FileShare, UserObject } from "../../lab/types";
import type { CmdContext, CommandDef } from "../runtime";
import { isNull, PSObject, toStr } from "../values";
import { wildcardMatch } from "../../lab/util";
import { asArray, command, p } from "./helpers";

const LAB = "Northstar.Lab";
const SMB = "Northstar.SmbShare";

function userFrom(ctx: CmdContext, value: unknown): UserObject {
  const world = ctx.rt.engine.world;
  let text = toStr(value);
  if (value instanceof PSObject) text = toStr(value.get("ObjectGUID") ?? value.get("objectGUID") ?? value.get("SamAccountName") ?? value.get("DistinguishedName"));
  const found = resolveIdentity(world, text, ["user"]);
  if (!found) {
    ctx.terminate(
      ctx.error(`Cannot find an object with identity: '${text}' under: '${world.domain.dn}'.`, {
        category: "ObjectNotFound",
        exceptionType: "Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException",
        exceptionTypes: ["Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException", "Microsoft.ActiveDirectory.Management.ADException", "System.Exception"],
        target: text,
      }),
    );
  }
  return found as UserObject;
}

function labFail(ctx: CmdContext, error: unknown): never {
  if (error instanceof LabError) {
    ctx.terminate(ctx.error(error.message, { category: error.code === "AccessDenied" ? "PermissionDenied" : "InvalidOperation", errorId: error.code }));
  }
  throw error;
}

const testLabSignIn = command({
  name: "Test-LabSignIn",
  module: LAB,
  kind: "Simulated",
  synopsis: "Evaluates whether an account could sign in right now, and why not.",
  description:
    "Checks the same account restrictions a domain controller applies (enabled, locked out, expired, password expired or must change) and returns the NTSTATUS code a 4625 event would carry. It's an evaluation, not a sign-in attempt, so it never increases the bad password count. The check is recorded in the audit log.",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true })],
  examples: [{ code: "Test-LabSignIn dokafor", remarks: "Result Success, or Failure with the reason." }],
  process(ctx, p) {
    const user = userFrom(ctx, p.Identity);
    let result;
    try {
      result = ctx.rt.engine.testSignIn(user.id, { source: "PowerShell" });
    } catch (error) {
      labFail(ctx, error);
    }
    ctx.emit(
      PSObject.from(
        {
          Identity: `${ctx.rt.engine.world.domain.netbios}\\${result.sam}`,
          Result: result.result,
          Status: result.status,
          Reason: result.reason,
          Checks: result.checks.map((c) => `[${c.passed ? "PASS" : "FAIL"}] ${c.name}: ${c.detail}`).join("\n"),
        },
        ["NorthstarLab.Lab.SignInResult"],
        { view: "list" },
      ),
    );
  },
});

const testLabShareAccess = command({
  name: "Test-LabShareAccess",
  module: LAB,
  kind: "Simulated",
  synopsis: "Works out a user's effective access to a file share, and which groups grant it.",
  description:
    "Builds the user's access token (their groups, nested groups and well-known groups), then evaluates the share permissions and the folder's NTFS permissions. Effective access is the more restrictive of the two; a matching Deny removes the right. The account must also be able to sign in. Recorded in the audit log, so it counts as verification in Service Desk scenarios.",
  params: [p.obj("Identity", { position: 0, mandatory: true, pipeline: true }), p.str("Path", { position: 1, mandatory: true, help: "UNC path of the share, for example \\\\NS-FS01\\Finance." })],
  examples: [{ code: "Test-LabShareAccess -Identity dokafor -Path \\\\NS-FS01\\Finance", remarks: "EffectiveAccess and the group path that grants it." }],
  process(ctx, p) {
    const user = userFrom(ctx, p.Identity);
    const world = ctx.rt.engine.world;
    const share = findShareByPath(world, toStr(p.Path));
    if (!share) {
      ctx.terminate(ctx.error(`The network path ${toStr(p.Path)} was not found. Shares on NS-FS01: ${Object.values(world.shares).map((s) => s.name).join(", ")}.`, { category: "ObjectNotFound", errorId: "PathNotFound", target: p.Path }));
    }
    let result;
    try {
      result = ctx.rt.engine.testShareAccess(user.id, (share as FileShare).id, { source: "PowerShell" });
    } catch (error) {
      labFail(ctx, error);
    }
    ctx.emit(
      PSObject.from(
        {
          Identity: `${world.domain.netbios}\\${user.sam}`,
          Path: result.unc,
          EffectiveAccess: result.level,
          SharePermission: result.shareLevel,
          NtfsPermission: result.ntfsLevel,
          CanAuthenticate: result.authenticated,
          Summary: result.summary,
          GrantedBy: result.matches.map((m) => `${m.layer} ${m.type} ${m.rights}: ${m.principal} (via ${m.via.join(" > ")})`).join("\n"),
        },
        ["NorthstarLab.Lab.ShareAccessResult"],
        { view: "list" },
      ),
    );
  },
});

function serverShares(ctx: CmdContext, server: string | null): { name: string; path: string; description: string; share?: FileShare }[] {
  const world = ctx.rt.engine.world;
  const admin = [
    { name: "ADMIN$", path: "C:\\Windows", description: "Remote Admin" },
    { name: "C$", path: "C:\\", description: "Default share" },
    { name: "IPC$", path: "", description: "Remote IPC" },
  ];
  const host = (server ?? "NS-ADM01").toUpperCase().split(".")[0];
  if (host === "NS-ADM01" || host === "LOCALHOST") return admin;
  const computer = Object.values(world.computers).find((c) => c.cn.toUpperCase() === host);
  if (!computer) {
    ctx.terminate(
      ctx.error(`The WinRM client cannot process the request because the server name '${server}' cannot be resolved.`, { category: "ResourceUnavailable", errorId: "HRESULT 0x80338000,Get-SmbShare", exceptionType: "Microsoft.Management.Infrastructure.CimException", target: server }),
    );
  }
  const shares = Object.values(world.shares)
    .filter((s) => s.serverId === computer?.id)
    .map((s) => ({ name: s.name, path: s.localPath, description: s.description, share: s }));
  return [...admin, ...(computer?.role === "Server" && shares.length ? [{ name: "D$", path: "D:\\", description: "Default share" }] : []), ...shares];
}

const getSmbShare = command({
  name: "Get-SmbShare",
  module: SMB,
  kind: "Simulated",
  synopsis: "Lists SMB shares on a computer (the local admin workstation unless you pass -CimSession).",
  params: [p.strs("Name", { position: 0 }), p.str("CimSession", { aliases: ["ComputerName"] })],
  examples: [{ code: "Get-SmbShare -CimSession NS-FS01", remarks: "Shares on the file server, including the hidden admin shares." }],
  process(ctx, p) {
    const names = (p.Name as string[] | undefined) ?? ["*"];
    for (const s of serverShares(ctx, (p.CimSession as string | undefined) ?? null)) {
      if (!names.some((n) => wildcardMatch(s.name, n))) continue;
      ctx.emit(PSObject.from({ Name: s.name, ScopeName: "*", Path: s.path, Description: s.description }, ["NorthstarLab.SmbShare.Share"], { view: "table" }));
    }
  },
});

function rightsText(ace: AceEntry, layer: "share" | "ntfs"): string {
  if (layer === "share") return ace.rights;
  switch (ace.rights) {
    case "FullControl":
      return "FullControl";
    case "Modify":
      return "Modify, Synchronize";
    case "ReadAndExecute":
      return "ReadAndExecute, Synchronize";
    default:
      return "Read, Synchronize";
  }
}

const getSmbShareAccess = command({
  name: "Get-SmbShareAccess",
  module: SMB,
  kind: "Simulated",
  synopsis: "Shows a share's share-level permissions.",
  params: [p.str("Name", { position: 0, mandatory: true }), p.str("CimSession", { aliases: ["ComputerName"] })],
  examples: [{ code: "Get-SmbShareAccess -Name Finance -CimSession NS-FS01", remarks: "Share permissions (NTFS permissions are separate: Get-Acl)." }],
  process(ctx, p) {
    const world = ctx.rt.engine.world;
    const found = serverShares(ctx, (p.CimSession as string | undefined) ?? null).find((s) => s.name.toLowerCase() === toStr(p.Name).toLowerCase());
    if (!found) {
      ctx.terminate(ctx.error(`No MSFT_SMBShare objects found with property 'Name' equal to '${toStr(p.Name)}'. Verify the value of the property and retry.`, { category: "ObjectNotFound", errorId: "CmdletizationQuery_NotFound_Name,Get-SmbShareAccess", target: p.Name }));
    }
    const share = found?.share;
    const aces = share ? share.shareAcl : [];
    if (!share) {
      ctx.emit(PSObject.from({ Name: found?.name, ScopeName: "*", AccountName: "BUILTIN\\Administrators", AccessControlType: "Allow", AccessRight: "Full" }, ["NorthstarLab.SmbShare.Access"], { view: "table" }));
      return;
    }
    for (const ace of aces) {
      ctx.emit(
        PSObject.from(
          { Name: share.name, ScopeName: "*", AccountName: principalName(world, ace), AccessControlType: ace.type, AccessRight: ace.rights === "FullControl" ? "Full" : ace.rights },
          ["NorthstarLab.SmbShare.Access"],
          { view: "table" },
        ),
      );
    }
  },
});

const getAcl = command({
  name: "Get-Acl",
  module: SMB,
  kind: "Simulated",
  synopsis: "Shows the NTFS permissions on a share's folder (UNC paths on NS-FS01).",
  params: [p.strs("Path", { position: 0, mandatory: true, pipelineByName: true })],
  examples: [
    { code: "Get-Acl \\\\NS-FS01\\Finance | Format-List", remarks: "Owner and access rules." },
    { code: "(Get-Acl \\\\NS-FS01\\Finance).Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited", remarks: "One row per access rule." },
  ],
  process(ctx, p) {
    const world = ctx.rt.engine.world;
    for (const path of asArray(p.Path).map(toStr)) {
      const share = findShareByPath(world, path);
      if (!share) {
        ctx.writeError(ctx.error(`Cannot find path '${path}' because it does not exist. Get-Acl here reads the share folders on NS-FS01, for example \\\\NS-FS01\\Finance.`, { category: "ObjectNotFound", errorId: "GetAcl_PathNotFound_Exception", target: path }));
        continue;
      }
      const access = share.ntfsAcl.map((ace) =>
        PSObject.from(
          {
            FileSystemRights: rightsText(ace, "ntfs"),
            AccessControlType: ace.type,
            IdentityReference: principalName(world, ace),
            IsInherited: Boolean(ace.inherited),
            InheritanceFlags: "ContainerInherit, ObjectInherit",
            PropagationFlags: "None",
          },
          ["NorthstarLab.Security.FileSystemAccessRule"],
          { view: "list" },
        ),
      );
      ctx.emit(
        PSObject.from(
          {
            Path: `Microsoft.PowerShell.Core\\FileSystem::${shareUnc(world, share)}`,
            Owner: share.owner,
            Group: `${world.domain.netbios}\\Domain Users`,
            Access: access,
            AccessToString: share.ntfsAcl.map((ace) => `${principalName(world, ace)} ${ace.type}  ${rightsText(ace, "ntfs")}`).join("\n"),
          },
          ["NorthstarLab.Security.DirectorySecurity"],
          { view: "list", display: ["Path", "Owner", "Group", "AccessToString"] },
        ),
      );
    }
  },
});

const getLabTicket = command({
  name: "Get-LabTicket",
  module: LAB,
  kind: "Simulated",
  synopsis: "Lists service desk tickets.",
  params: [p.str("Id", { position: 0 }), p.str("Status")],
  process(ctx, p) {
    const world = ctx.rt.engine.world;
    for (const t of Object.values(world.tickets)) {
      if (typeof p.Id === "string" && !wildcardMatch(t.id, p.Id)) continue;
      if (typeof p.Status === "string" && !wildcardMatch(t.status, p.Status)) continue;
      const reporter = world.users[t.reporterId];
      ctx.emit(
        PSObject.from(
          {
            Id: t.id,
            Status: t.status,
            Priority: t.priority,
            Title: t.title,
            Reporter: reporter ? reporter.sam : "(deleted)",
            Created: new Date(t.created),
            AssignedTo: t.assigneeId ? world.users[t.assigneeId]?.sam ?? null : null,
          },
          ["NorthstarLab.Lab.Ticket"],
          { view: "table", display: ["Id", "Status", "Priority", "Title"] },
        ),
      );
    }
  },
});

const getLabAuditLog = command({
  name: "Get-LabAuditLog",
  module: LAB,
  kind: "Simulated",
  synopsis: "Reads the lab's audit log (every change, denial and verification test).",
  params: [p.int("Last", { position: 0 }), p.str("Actor"), p.str("Operation"), p.str("Outcome", { validateSet: ["Success", "Denied", "Failed"] }), p.str("Target")],
  examples: [{ code: "Get-LabAuditLog -Last 10", remarks: "The ten most recent entries." }, { code: "Get-LabAuditLog -Target dokafor* | Format-List", remarks: "Everything that happened to one account." }],
  process(ctx, p) {
    let entries = ctx.rt.engine.world.audit.filter(
      (e) =>
        (typeof p.Actor !== "string" || wildcardMatch(e.actor, p.Actor)) &&
        (typeof p.Operation !== "string" || wildcardMatch(e.operation, p.Operation)) &&
        (typeof p.Outcome !== "string" || e.outcome.toLowerCase() === p.Outcome.toLowerCase()) &&
        (typeof p.Target !== "string" || wildcardMatch(e.target, p.Target)),
    );
    entries = entries.slice(-(typeof p.Last === "number" ? p.Last : 20));
    for (const e of entries) {
      ctx.emit(
        PSObject.from(
          {
            Seq: e.seq,
            Time: new Date(e.at),
            Actor: e.actor,
            Source: e.source,
            Operation: e.operation,
            Target: e.target,
            Outcome: e.outcome,
            Message: e.message,
            Changes: (e.changes ?? []).map((c) => `${c.attribute}: '${c.before}' -> '${c.after}'`),
          },
          ["NorthstarLab.Lab.AuditEntry"],
          { view: "table", display: ["Seq", "Time", "Actor", "Operation", "Target", "Outcome"] },
        ),
      );
    }
  },
});

const whoami = command({
  name: "whoami",
  module: LAB,
  kind: "Simulated",
  synopsis: "Shows the account you're acting as (switch persona in the top bar).",
  params: [p.sw("Groups"), p.sw("Upn"), p.sw("Fqdn"), p.sw("All")],
  process(ctx, p) {
    const world = ctx.rt.engine.world;
    if (ctx.rt.engine.systemContext()) {
      ctx.emit("nt authority\\system");
      return;
    }
    const actor = ctx.rt.engine.actor();
    if (!actor) {
      ctx.terminate(ctx.error("The persona account no longer exists.", { category: "ObjectNotFound" }));
      return;
    }
    if (p.Upn) {
      ctx.emit(actor.upn);
      return;
    }
    if (p.Fqdn) {
      ctx.emit(dnOf(world, actor.id));
      return;
    }
    if (p.Groups || p.All) {
      ctx.emit(`${world.domain.netbios.toLowerCase()}\\${actor.sam}`);
      for (const g of transitiveGroups(world, actor.id)) {
        ctx.emit(PSObject.from({ "Group Name": `${world.domain.netbios}\\${g.group.sam}`, Type: "Group", SID: g.group.sid, Via: g.path.length > 1 ? g.path.map((id) => world.groups[id]?.sam).join(" > ") : "direct" }, ["NorthstarLab.Lab.GroupInformation"], { view: "table" }));
      }
      return;
    }
    ctx.emit(`${world.domain.netbios.toLowerCase()}\\${actor.sam}`);
    void isNull;
  },
});

export const LAB_COMMANDS: CommandDef[] = [testLabSignIn, testLabShareAccess, getSmbShare, getSmbShareAccess, getAcl, getLabTicket, getLabAuditLog, whoami];
