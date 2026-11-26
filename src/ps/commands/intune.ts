// Microsoft Graph PowerShell for Intune (Microsoft.Graph.DeviceManagement and
// the beta device health script cmdlets): managed devices and remote actions,
// compliance policies, configuration profiles, remediations and apps. Calls
// need a Graph session (Connect-MgGraph) with the right scopes, and the
// persona's Intune role decides what it may do.

import { SCRIPT_STATUS_LABEL } from "../../lab/endpoint-ops";
import {
  ALL_DEVICES,
  ALL_USERS,
  appStatuses,
  complianceOf,
  deviceByRef,
  deviceFacts,
  deviceRecord,
  deviceState,
  enrolledAtOf,
  evaluateCompliance,
  intuneDeviceId,
  lastScriptRun,
  managedComputers,
  primaryUser,
  scriptsForDevice,
} from "../../lab/endpoints";
import { cloudUserBySource } from "../../lab/entra";
import type { ComputerObject, World } from "../../lab/types";
import { isWhatIf } from "../../lab/lab-error";
import { ODataError, parseODataFilter, pathGetter } from "../../lab/odata-filter";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { isNull, PSObject, toStr } from "../values";
import { cloudCall, graphFail, graphSession, PS, world } from "./cloud-common";
import { command, p } from "./helpers";

const MOD = "Microsoft.Graph.DeviceManagement";
const BETA = "Microsoft.Graph.Beta.DeviceManagement";
const APPS = "Microsoft.Graph.Devices.CorporateManagement";
const UNIT = (t: string) => `Microsoft.Graph.PowerShell.Models.MicrosoftGraph${t}`;
const READ_DEVICES = ["DeviceManagementManagedDevices.Read.All", "DeviceManagementManagedDevices.ReadWrite.All"];
const PRIVILEGED = ["DeviceManagementManagedDevices.PrivilegedOperations.All"];
const READ_CONFIG = ["DeviceManagementConfiguration.Read.All", "DeviceManagementConfiguration.ReadWrite.All"];
const READ_APPS = ["DeviceManagementApps.Read.All", "DeviceManagementApps.ReadWrite.All"];
const GB = 1073741824;

function filterBy<T>(ctx: CmdContext, items: T[], filter: unknown, record: (item: T) => Record<string, unknown>): T[] {
  if (isNull(filter) || filter === undefined || toStr(filter).trim() === "") return items;
  try {
    const predicate = parseODataFilter(toStr(filter));
    return items.filter((i) => predicate(pathGetter(record(i))));
  } catch (error) {
    if (error instanceof ODataError) graphFail(ctx, "InvalidArgument", "BadRequest", error.message);
    throw error;
  }
}

function page<T>(items: T[], params: Params): T[] {
  if (params.All) return items;
  const top = params.Top === undefined ? 1000 : Math.max(0, Number(params.Top));
  return items.slice(0, top);
}

const COMPLIANCE: Record<string, string> = { Compliant: "compliant", NonCompliant: "noncompliant", InGracePeriod: "inGracePeriod", NotEvaluated: "unknown" };

function deviceRecordFor(w: World, c: ComputerObject, now: number): Record<string, unknown> {
  const rec = deviceRecord(w, c.id);
  const st = deviceState(w, c.id, now);
  const facts = deviceFacts(c);
  const user = primaryUser(w, c);
  const cloud = user ? cloudUserBySource(w.entra, user.id) : undefined;
  return {
    Id: intuneDeviceId(c),
    DeviceName: c.cn,
    UserPrincipalName: cloud?.userPrincipalName ?? "",
    UserDisplayName: user?.displayName ?? "",
    OperatingSystem: "Windows",
    OSVersion: `10.0.${st.osBuild}`,
    ComplianceState: COMPLIANCE[complianceOf(w, c).state],
    LastSyncDateTime: new Date(rec?.lastCheckIn ?? 0),
    EnrolledDateTime: new Date(enrolledAtOf(w, c)),
    ManagementAgent: "mdm",
    ManagedDeviceOwnerType: "company",
    DeviceEnrollmentType: "windowsAzureADJoin",
    JoinType: "hybridAzureADJoined",
    Manufacturer: facts.manufacturer,
    Model: facts.model,
    SerialNumber: facts.serial,
    IsEncrypted: st.bitlocker !== "Off",
    FreeStorageSpaceInBytes: Math.round(st.freeGb * GB),
    TotalStorageSpaceInBytes: Math.round((facts.diskGb - 1.4) * GB),
    PhysicalMemoryInBytes: facts.ramGb * GB,
  };
}

function deviceObject(w: World, c: ComputerObject, now: number): PSObject {
  const r = deviceRecordFor(w, c, now);
  return PSObject.from(r, [UNIT("ManagedDevice")], { display: ["Id", "DeviceName", "UserPrincipalName", "ComplianceState", "OSVersion", "LastSyncDateTime"], view: "table", toStringValue: String(r.Id) });
}

function device(ctx: CmdContext, ref: unknown): ComputerObject {
  const c = deviceByRef(world(ctx), toStr(ref));
  if (!c) graphFail(ctx, "NotFound", "ResourceNotFound", `The managed device '${toStr(ref)}' wasn't found.`);
  return c as ComputerObject;
}

function emitAction(ctx: CmdContext, result: unknown): void {
  if (!result || isWhatIf(result)) return;
  const r = result as { message: string; queued: boolean };
  ctx.writeVerbose(r.message);
  if (r.queued) ctx.writeWarning(r.message);
}

const getManagedDevice = command({
  name: "Get-MgDeviceManagementManagedDevice",
  module: MOD,
  kind: "Simulated",
  synopsis: "Lists Intune managed devices (or one by -ManagedDeviceId; the lab also accepts the device name).",
  examples: [
    { code: "Get-MgDeviceManagementManagedDevice -Filter \"complianceState eq 'noncompliant'\" | Select-Object DeviceName, UserPrincipalName, LastSyncDateTime", remarks: "Devices that aren't compliant." },
    { code: "Get-MgDeviceManagementManagedDevice -Filter \"deviceName eq 'NS-LT-0042'\"", remarks: "One device by name." },
  ],
  params: [p.str("ManagedDeviceId", { position: 0 }), p.str("Filter"), p.int("Top"), p.sw("All"), p.strs("Property")],
  end(ctx, params) {
    graphSession(ctx, READ_DEVICES);
    const allowed = ctx.rt.engine.endpoints.can("devices.read");
    if (!allowed.allowed) graphFail(ctx, "AccessDenied", "Forbidden", "The signed-in user isn't authorised to perform this operation in Microsoft Intune (role-based access control).", allowed.reason);
    const w = world(ctx);
    const now = ctx.rt.engine.now();
    if (params.ManagedDeviceId !== undefined) {
      ctx.emit(deviceObject(w, device(ctx, params.ManagedDeviceId), now));
      return;
    }
    const list = filterBy(ctx, managedComputers(w), params.Filter, (c) => deviceRecordFor(w, c, now));
    for (const c of page(list, params)) ctx.emit(deviceObject(w, c, now));
  },
});

function remote(name: string, synopsis: string, run: (ctx: CmdContext, id: string, params: Params) => unknown, extra: CommandDef["params"] = []): CommandDef {
  return command({
    name,
    module: MOD,
    kind: "Simulated",
    synopsis,
    notes: "Needs DeviceManagementManagedDevices.PrivilegedOperations.All and an Intune role that allows remote tasks (Help Desk Operator or above). An offline device gets the action when it next checks in.",
    params: [p.str("ManagedDeviceId", { position: 0, mandatory: true, pipelineByName: true, aliases: ["Id"] }), ...extra, p.sw("PassThru")],
    supportsShouldProcess: true,
    process(ctx, params) {
      graphSession(ctx, PRIVILEGED);
      const c = device(ctx, params.ManagedDeviceId);
      if (!ctx.shouldProcess(c.cn, name)) return;
      const result = cloudCall(ctx, "graph", () => run(ctx, c.id, params));
      emitAction(ctx, result);
      if (params.PassThru) ctx.emit(true);
    },
  });
}

const syncDevice = remote("Sync-MgDeviceManagementManagedDevice", "Asks a device to check in with Intune now (profiles, apps, compliance, scripts).", (ctx, id) => ctx.rt.engine.endpoints.sync(id, PS));
const restartDevice = remote("Restart-MgDeviceManagementManagedDeviceNow", "Restarts a managed device.", (ctx, id) => ctx.rt.engine.endpoints.restart(id, PS));
const scanDevice = remote("Invoke-MgScanDeviceManagementManagedDeviceWindowsDefender", "Runs a Microsoft Defender scan on a device (-QuickScan, or a full scan).", (ctx, id, params) => ctx.rt.engine.endpoints.defender(id, params.QuickScan ? "quickScan" : "fullScan", PS), [p.sw("QuickScan")]);
const updateSignature = remote("Update-MgDeviceManagementManagedDeviceWindowsDefenderSignature", "Updates Microsoft Defender security intelligence on a device.", (ctx, id) => ctx.rt.engine.endpoints.defender(id, "signatures", PS));

const runRemediation = command({
  name: "Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation",
  module: BETA,
  kind: "Simulated",
  synopsis: "Runs a remediation (device health script) on one device now: detection, remediation if needed, detection again.",
  notes: "Needs DeviceManagementManagedDevices.PrivilegedOperations.All and an Intune role that can run remediations (Help Desk Operator, Endpoint Security Manager, Intune Administrator).",
  examples: [{ code: "Initialize-MgBetaDeviceManagementManagedDeviceOnDemandProactiveRemediation -ManagedDeviceId NS-LT-0042 -ScriptPolicyId rem-bitlocker", remarks: "The lab accepts device names and script ids or names." }],
  params: [p.str("ManagedDeviceId", { position: 0, mandatory: true }), p.str("ScriptPolicyId", { position: 1, mandatory: true }), p.sw("PassThru")],
  supportsShouldProcess: true,
  end(ctx, params) {
    graphSession(ctx, PRIVILEGED);
    const c = device(ctx, params.ManagedDeviceId);
    if (!ctx.shouldProcess(c.cn, `Run remediation ${toStr(params.ScriptPolicyId)}`)) return;
    const result = cloudCall(ctx, "graph", () => ctx.rt.engine.endpoints.runRemediation(c.id, toStr(params.ScriptPolicyId), PS));
    emitAction(ctx, result);
    if (result && !isWhatIf(result)) {
      const run = result.runs?.[0];
      if (run) ctx.writeHost(`${c.cn}: ${SCRIPT_STATUS_LABEL[run.status]}${run.output ? `\n${run.output}` : ""}`);
    }
    if (params.PassThru) ctx.emit(true);
  },
});

const getCompliancePolicy = command({
  name: "Get-MgDeviceManagementDeviceCompliancePolicy",
  module: MOD,
  kind: "Simulated",
  synopsis: "Lists Intune compliance policies.",
  params: [p.str("DeviceCompliancePolicyId", { position: 0 })],
  end(ctx, params) {
    graphSession(ctx, READ_CONFIG);
    for (const pol of world(ctx).endpoints.compliancePolicies) {
      if (params.DeviceCompliancePolicyId !== undefined && pol.id !== toStr(params.DeviceCompliancePolicyId) && pol.name.toLowerCase() !== toStr(params.DeviceCompliancePolicyId).toLowerCase()) continue;
      ctx.emit(
        PSObject.from(
          {
            Id: pol.id,
            DisplayName: pol.name,
            LastModifiedDateTime: new Date(pol.modified),
            BitLockerEnabled: pol.requireBitLocker,
            DefenderEnabled: pol.requireRealtime,
            RtpEnabled: pol.requireRealtime,
            ActiveFirewallRequired: pol.requireFirewall,
            SignatureOutOfDate: pol.maxSignatureAgeDays !== null,
            OsMinimumVersion: pol.minOsBuild,
            GracePeriodHours: pol.graceDays * 24,
          },
          [UNIT("Windows10CompliancePolicy")],
          { display: ["Id", "DisplayName", "LastModifiedDateTime"], view: "table", toStringValue: pol.id },
        ),
      );
    }
  },
});

const getCompliancePolicyState = command({
  name: "Get-MgDeviceManagementManagedDeviceCompliancePolicyState",
  module: MOD,
  kind: "Simulated",
  synopsis: "Shows each compliance setting's result on a device (as of its last check-in).",
  params: [p.str("ManagedDeviceId", { position: 0, mandatory: true })],
  end(ctx, params) {
    graphSession(ctx, READ_DEVICES);
    const w = world(ctx);
    const c = device(ctx, params.ManagedDeviceId);
    const at = Date.parse(deviceRecord(w, c.id)?.lastCheckIn ?? "") || ctx.rt.engine.now();
    for (const r of evaluateCompliance(w, c, at)) {
      for (const s of r.settings) {
        ctx.emit(PSObject.from({ DisplayName: r.policy.name, Setting: s.setting, State: s.ok ? "compliant" : "noncompliant", Detail: s.detail }, [UNIT("DeviceCompliancePolicySettingState")], { display: ["DisplayName", "Setting", "State", "Detail"], view: "table" }));
      }
    }
  },
});

function groupName(w: World, id: string): string {
  return id === ALL_USERS ? "All users" : id === ALL_DEVICES ? "All devices" : (w.entra.groups[id]?.displayName ?? id);
}

const getConfiguration = command({
  name: "Get-MgDeviceManagementDeviceConfiguration",
  module: MOD,
  kind: "Simulated",
  synopsis: "Lists Intune configuration profiles with their assignments and current version.",
  params: [p.str("DeviceConfigurationId", { position: 0 })],
  end(ctx, params) {
    graphSession(ctx, READ_CONFIG);
    const w = world(ctx);
    for (const prof of w.endpoints.profiles) {
      if (params.DeviceConfigurationId !== undefined && prof.id !== toStr(params.DeviceConfigurationId) && prof.name.toLowerCase() !== toStr(params.DeviceConfigurationId).toLowerCase()) continue;
      const v = prof.history[0];
      ctx.emit(
        PSObject.from(
          {
            Id: prof.id,
            DisplayName: prof.name,
            Description: prof.description,
            Type: prof.type,
            Version: v.version,
            LastModifiedDateTime: new Date(v.modified),
            LastModifiedBy: v.by,
            Assignments: prof.assignments.filter((a) => !a.removedAt).map((a) => `${a.intent === "exclude" ? "Exclude: " : ""}${groupName(w, a.groupId)}`),
            Settings: v.settings.map((s) => (s.kind === "registry" ? `${s.key}\\${s.name} = ${String(s.value)}` : s.kind === "service" ? `Service ${s.service}: ${s.startType}` : `Printer ${s.printer}`)),
          },
          [UNIT("DeviceConfiguration")],
          { display: ["Id", "DisplayName", "Version", "LastModifiedDateTime"], view: "table", toStringValue: prof.id },
        ),
      );
    }
  },
});

const getHealthScripts = command({
  name: "Get-MgBetaDeviceManagementDeviceHealthScript",
  module: BETA,
  kind: "Simulated",
  synopsis: "Lists remediations and platform scripts (the lab lists both).",
  params: [p.str("DeviceHealthScriptId", { position: 0 })],
  end(ctx, params) {
    graphSession(ctx, READ_CONFIG);
    const w = world(ctx);
    for (const s of w.endpoints.scripts) {
      if (params.DeviceHealthScriptId !== undefined && s.id !== toStr(params.DeviceHealthScriptId) && s.name.toLowerCase() !== toStr(params.DeviceHealthScriptId).toLowerCase()) continue;
      ctx.emit(
        PSObject.from(
          {
            Id: s.id,
            DisplayName: s.name,
            Description: s.description,
            Kind: s.kind === "remediation" ? "Remediation" : "Platform script",
            RunSchedule: s.schedule,
            Version: s.version,
            Publisher: s.author,
            LastModifiedDateTime: new Date(s.modified),
            Assignments: s.assignments.filter((a) => !a.removedAt).map((a) => groupName(w, a.groupId)),
            DetectionScriptContent: s.detection ?? "",
            RemediationScriptContent: s.script,
          },
          [UNIT("DeviceHealthScript")],
          { display: ["Id", "DisplayName", "Kind", "RunSchedule", "Version"], view: "table", toStringValue: s.id },
        ),
      );
    }
  },
});

const getHealthScriptRunStates = command({
  name: "Get-MgBetaDeviceManagementDeviceHealthScriptDeviceRunState",
  module: BETA,
  kind: "Simulated",
  synopsis: "Shows the last result of a script or remediation on each device in scope.",
  examples: [{ code: "Get-MgBetaDeviceManagementDeviceHealthScriptDeviceRunState -DeviceHealthScriptId rem-spooler | Group-Object RemediationState", remarks: "How the spooler remediation is doing across devices." }],
  params: [p.str("DeviceHealthScriptId", { position: 0, mandatory: true }), p.str("Filter"), p.int("Top"), p.sw("All")],
  end(ctx, params) {
    graphSession(ctx, READ_CONFIG);
    const w = world(ctx);
    const ref = toStr(params.DeviceHealthScriptId).toLowerCase();
    const script = w.endpoints.scripts.find((s) => s.id.toLowerCase() === ref || s.name.toLowerCase() === ref);
    if (!script) graphFail(ctx, "NotFound", "ResourceNotFound", `No device health script '${toStr(params.DeviceHealthScriptId)}'.`);
    const rows = managedComputers(w)
      .map((c) => ({ c, run: script ? lastScriptRun(w, c, script) : null, assigned: script ? scriptsForDevice(w, c).includes(script) : false }))
      .filter((x) => x.run || x.assigned)
      .map(({ c, run }) => ({
        DeviceName: c.cn,
        ManagedDeviceId: intuneDeviceId(c),
        DetectionState: !run ? "pending" : run.status === "WithoutIssues" || run.status === "Success" ? "success" : run.status === "Error" ? "scriptError" : "fail",
        RemediationState: !run ? "unknown" : run.status === "IssueFixed" ? "success" : run.status === "RemediationFailed" ? "remediationFailed" : run.status === "IssueRemains" ? "fail" : run.status === "WithoutIssues" ? "skipped" : "unknown",
        Result: run ? SCRIPT_STATUS_LABEL[run.status] : "Pending",
        LastStateUpdateDateTime: run ? new Date(run.at) : null,
        PreRemediationDetectionScriptOutput: run?.detectionOutput ?? "",
        RemediationScriptOutput: run?.output ?? "",
      }));
    for (const r of page(filterBy(ctx, rows, params.Filter, (x) => x), params)) {
      ctx.emit(PSObject.from(r, [UNIT("DeviceHealthScriptDeviceState")], { display: ["DeviceName", "DetectionState", "RemediationState", "LastStateUpdateDateTime"], view: "table" }));
    }
  },
});

const getMobileApp = command({
  name: "Get-MgDeviceAppManagementMobileApp",
  module: APPS,
  kind: "Simulated",
  synopsis: "Lists apps deployed with Intune, with assignments and install counts.",
  params: [p.str("MobileAppId", { position: 0 })],
  end(ctx, params) {
    graphSession(ctx, READ_APPS);
    const w = world(ctx);
    const devices = managedComputers(w);
    for (const a of w.endpoints.apps) {
      if (params.MobileAppId !== undefined && a.id !== toStr(params.MobileAppId) && a.name.toLowerCase() !== toStr(params.MobileAppId).toLowerCase()) continue;
      const states = devices.flatMap((c) => appStatuses(w, c).filter((s) => s.app.id === a.id));
      ctx.emit(
        PSObject.from(
          {
            Id: a.id,
            DisplayName: a.name,
            Publisher: a.publisher,
            DisplayVersion: a.version,
            AppType: a.type,
            Assignments: a.assignments.filter((x) => !x.removedAt).map((x) => `${x.intent}: ${groupName(w, x.groupId)}`),
            DependsOn: a.dependsOn ? (w.endpoints.apps.find((d) => d.id === a.dependsOn)?.name ?? a.dependsOn) : null,
            InstalledDeviceCount: states.filter((s) => s.state === "Installed").length,
            FailedDeviceCount: states.filter((s) => s.state === "Failed").length,
            PendingInstallDeviceCount: states.filter((s) => s.state === "Pending").length,
            LastModifiedDateTime: new Date(a.modified),
          },
          [UNIT("Win32LobApp")],
          { display: ["Id", "DisplayName", "DisplayVersion", "InstalledDeviceCount", "FailedDeviceCount"], view: "table", toStringValue: a.id },
        ),
      );
    }
  },
});

export const INTUNE_COMMANDS: CommandDef[] = [getManagedDevice, syncDevice, restartDevice, scanDevice, updateSignature, runRemediation, getCompliancePolicy, getCompliancePolicyState, getConfiguration, getHealthScripts, getHealthScriptRunStates, getMobileApp];

