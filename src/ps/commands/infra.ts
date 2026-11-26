// Simulated Windows infrastructure cmdlets: services, remoting, connectivity,
// DNS client and server, Windows Defender Firewall, event logs and device
// diagnostics. Each one reads or changes the shared lab through the
// LabEngine, as the computer the command runs on (NS-ADM01, or the target of
// Invoke-Command).

import { LabError, type LabErrorCode } from "../../lab/engine";
import {
  computerByName,
  diagnoseComputer,
  dnsRecords,
  dnsServerAnswers,
  domainControllers,
  endpointOf,
  EVENT_LOGS,
  eventsFor,
  firewallEnabled,
  firewallRulesOf,
  fqdn,
  isIpv4,
  isOnline,
  locateDomainController,
  pdc,
  relativeName,
  resolveName,
  servicesOf,
  serviceRunning,
  subnetOf,
  testConnection,
  zoneName,
  type EffectiveRule,
  type Endpoint,
  type RenderedEvent,
  type ServiceState,
} from "../../lab/infra";
import { authorize } from "../../lab/permissions";
import type { ComputerObject, DnsRecord, World } from "../../lab/types";
import { hasWildcard, wildcardMatch } from "../../lab/util";
import type { ErrorCategory } from "../errors";
import type { CmdContext, CommandDef, Params } from "../runtime";
import { enumerate, isEnumerable, isNull, PSHashtable, PSObject, ScriptBlockValue, TimeSpanValue, toNumber, toStr } from "../values";
import { asArray, command, p } from "./helpers";

const MGMT = "Northstar.Management";
const NET = "Northstar.NetTCPIP";
const DNSC = "Northstar.DnsClient";
const DNSS = "Northstar.DnsServer";
const NETSEC = "Northstar.NetSecurity";
const DIAG = "Northstar.Diagnostics";
const LAB = "Northstar.Lab";

const CATEGORY: Record<LabErrorCode, ErrorCategory> = {
  NotFound: "ObjectNotFound",
  AlreadyExists: "ResourceExists",
  InvalidArgument: "InvalidArgument",
  AccessDenied: "PermissionDenied",
  Constraint: "InvalidOperation",
  PasswordPolicy: "InvalidData",
  NotSupported: "NotImplemented",
  Unavailable: "ResourceUnavailable",
};

const PS = { source: "PowerShell" } as const;

function labRecord(ctx: CmdContext, error: LabError, errorId?: string) {
  return ctx.error(error.message, { category: CATEGORY[error.code], errorId: errorId ?? `${error.code},${ctx.name}`, target: error.target });
}

/** Run an engine call; LabErrors become terminating errors (or non-terminating with soft). */
function call<T>(ctx: CmdContext, fn: () => T, options: { soft?: boolean; errorId?: string } = {}): T | undefined {
  try {
    return fn();
  } catch (error) {
    if (error instanceof LabError) {
      const record = labRecord(ctx, error, options.errorId);
      if (options.soft) {
        ctx.writeError(record);
        return undefined;
      }
      ctx.terminate(record);
    }
    throw error;
  }
}

function world(ctx: CmdContext): World {
  return ctx.rt.engine.world;
}

/** The computer this command runs on. */
function here(ctx: CmdContext): ComputerObject {
  const c = computerByName(world(ctx), ctx.rt.computer);
  if (!c) ctx.terminate(ctx.error(`The computer ${ctx.rt.computer} no longer exists in the lab.`, { category: "ObjectNotFound", errorId: "ComputerNotFound" }));
  return c as ComputerObject;
}

function hereEndpoint(ctx: CmdContext): Endpoint {
  const c = here(ctx);
  return endpointOf(world(ctx), c.id) ?? ctx.rt.engine.adminEndpoint();
}

type RemoteProblem = { kind: "notfound" | "unreachable" | "denied"; message: string };

function isProblem(value: ComputerObject | RemoteProblem): value is RemoteProblem {
  return value.kind !== "computer";
}

/** Connect to another computer over WinRM (Invoke-Command, -CimSession) as the acting persona. */
function connect(ctx: CmdContext, name: string, options: { needsWinRM?: boolean } = {}): ComputerObject | RemoteProblem {
  const w = world(ctx);
  const local = here(ctx);
  if (/^(localhost|\.)$/i.test(name.trim()) || computerByName(w, name)?.id === local.id) return local;
  const probe = testConnection(w, hereEndpoint(ctx), name, 5985);
  const host = probe.targetId ? w.computers[probe.targetId] : undefined;
  if (probe.stage === "dns") {
    return { kind: "notfound", message: `WinRM cannot process the request. The following error occurred while using Kerberos authentication: Cannot find the computer ${name}. Verify that the computer exists on the network and that the name provided is spelled correctly.` };
  }
  if (!host || !isOnline(w, host.id) || (options.needsWinRM !== false && (!probe.tcpSucceeded || !serviceRunning(w, host.id, "WinRM")))) {
    return { kind: "unreachable", message: "WinRM cannot complete the operation. Verify that the specified computer name is valid, that the computer is accessible over the network, and that a firewall exception for the WinRM service is enabled and allows access from this computer." };
  }
  const actor = ctx.rt.engine.actor();
  const auth = actor ? authorize(w, actor.id, "computer.remote", { containerId: host.parentId }) : null;
  if (!auth?.allowed) return { kind: "denied", message: `Access is denied. ${w.domain.netbios}\\${actor?.sam ?? "unknown"} (${ctx.rt.engine.personaRole()}) can't connect to ${host.cn}: ${auth?.reason ?? "no acting account."}` };
  return host;
}

/** The computer a -CimSession / -ComputerName parameter points at (terminating on failure). */
export function targetHost(ctx: CmdContext, value: unknown, options: { needsWinRM?: boolean } = {}): ComputerObject {
  if (isNull(value) || value === undefined) return here(ctx);
  const name = toStr(value);
  const result = connect(ctx, name, options);
  if (isProblem(result)) {
    ctx.terminate(ctx.error(result.message, { category: result.kind === "denied" ? "PermissionDenied" : "ResourceUnavailable", errorId: result.kind === "denied" ? "AccessDenied" : "WinRMConnectFailed", target: name }));
  }
  return result as ComputerObject;
}

function nameList(value: unknown): string[] {
  return asArray(value).map((v) => toStr(v)).filter((v) => v !== "");
}

function matchesAny(value: string, patterns: string[]): boolean {
  return patterns.some((pt) => (hasWildcard(pt) ? wildcardMatch(value, pt) : value.toLowerCase() === pt.toLowerCase()));
}

function seconds(ctx: CmdContext, value: unknown): number | undefined {
  if (value === undefined || isNull(value)) return undefined;
  if (value instanceof TimeSpanValue) return Math.round(value.ms / 1000);
  const text = toStr(value);
  const m = /^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})$/.exec(text.trim());
  if (m) return (Number(m[1] ?? 0) * 86400) + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
  const n = toNumber(value, true);
  if (!Number.isFinite(n)) ctx.terminate(ctx.error(`Cannot convert '${text}' to a time span.`, { category: "InvalidArgument", errorId: "InvalidTimeToLive" }));
  return n;
}

function ttlText(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

// --------------------------------------------------------------- services
function serviceObject(w: World, c: ComputerObject, s: ServiceState): PSObject {
  return PSObject.from(
    {
      Status: s.status,
      Name: s.name,
      DisplayName: s.displayName,
      StartType: s.startType,
      ServiceName: s.name,
      MachineName: c.cn,
      CanStop: s.status === "Running" && !s.noStop,
      DependentServices: s.dependents,
      ServicesDependedOn: s.dependsOn ?? [],
      UserName: s.logOnAs ? `${w.domain.netbios}\\${s.logOnAs}` : "LocalSystem",
    },
    ["System.ServiceProcess.ServiceController", "System.ComponentModel.Component", "System.Object"],
    { display: ["Status", "Name", "DisplayName"], view: "table", toStringValue: "System.ServiceProcess.ServiceController" },
  );
}

/** Resolve -Name values (wildcards allowed) or piped service objects to [computer, service]. */
function servicesFrom(ctx: CmdContext, params: Params, item: unknown, hasItem: boolean): [ComputerObject, ServiceState][] {
  const w = world(ctx);
  if (hasItem && item instanceof PSObject) {
    const c = computerByName(w, toStr(item.get("MachineName") ?? ctx.rt.computer)) ?? here(ctx);
    const s = servicesOf(w, c.id).find((x) => x.name.toLowerCase() === toStr(item.get("Name") ?? item.get("ServiceName")).toLowerCase());
    return s ? [[c, s]] : [];
  }
  const c = here(ctx);
  const names = hasItem ? [toStr(item)] : nameList(params.Name);
  const display = nameList(params.DisplayName);
  const all = servicesOf(w, c.id);
  const out: [ComputerObject, ServiceState][] = [];
  for (const name of names) {
    const found = all.filter((s) => matchesAny(s.name, [name]) || (!hasWildcard(name) && s.displayName.toLowerCase() === name.toLowerCase()));
    if (found.length === 0 && !hasWildcard(name)) {
      ctx.writeError(ctx.error(`Cannot find any service with service name '${name}'.`, { category: "ObjectNotFound", errorId: `NoServiceFoundForGivenName,Microsoft.PowerShell.Commands.${ctx.name.replace(/-/g, "")}Command`, target: name }));
    }
    for (const s of found) out.push([c, s]);
  }
  for (const name of display) {
    const found = all.filter((s) => matchesAny(s.displayName, [name]));
    if (found.length === 0 && !hasWildcard(name)) {
      ctx.writeError(ctx.error(`Cannot find any service with display name '${name}'.`, { category: "ObjectNotFound", errorId: "NoServiceFoundForGivenDisplayName", target: name }));
    }
    for (const s of found) out.push([c, s]);
  }
  return out;
}

function serviceControl(name: "Start-Service" | "Stop-Service" | "Restart-Service", action: "start" | "stop" | "restart"): CommandDef {
  return command({
    name,
    module: MGMT,
    kind: "Simulated",
    synopsis: `${action === "start" ? "Starts" : action === "stop" ? "Stops" : "Stops and then starts"} one or more services on the computer the command runs on.`,
    notes: "Runs on NS-ADM01 unless used inside Invoke-Command -ComputerName. Needs 'Start, stop and configure services' on the computer's OU.",
    examples: [
      { code: `Invoke-Command -ComputerName NS-PRT01 { ${name} -Name Spooler${action === "stop" ? "" : ""} }`, remarks: `${action === "stop" ? "Stops" : action === "start" ? "Starts" : "Restarts"} the Print Spooler on the print server.` },
      { code: `Get-Service Spooler | ${name}${action === "start" ? "" : " -Force"}`, remarks: "Pipes a service from Get-Service." },
    ],
    params: [
      p.strs("Name", { position: 0, aliases: ["ServiceName"], sets: ["Default"], pipelineByName: true }),
      p.strs("DisplayName", { sets: ["DisplayName"] }),
      p.objs("InputObject", { pipeline: true, sets: ["InputObject"] }),
      ...(action === "start" ? [] : [p.sw("Force")]),
      p.sw("PassThru"),
    ],
    defaultSet: "Default",
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    process(ctx, params, input) {
      const items = input.hasInput ? (isEnumerable(input.value) ? enumerate(input.value) : [input.value]) : params.InputObject !== undefined ? asArray(params.InputObject) : [undefined];
      for (const item of items) {
        const pairs = item === undefined ? servicesFrom(ctx, params, undefined, false) : servicesFrom(ctx, params, item, true);
        for (const [c, s] of pairs) {
          if (!ctx.shouldProcess(`${s.displayName} (${s.name})`, name)) continue;
          const result = call(ctx, () => ctx.rt.engine.controlService(c.id, s.name, action, { ...PS, force: Boolean(params.Force) }), {
            soft: true,
            errorId: `${action === "start" ? "CouldNotStartService" : "CouldNotStopService"},Microsoft.PowerShell.Commands.${name.replace(/-/g, "")}Command`,
          });
          if (result && params.PassThru && !("whatIf" in result)) ctx.emit(serviceObject(world(ctx), c, result));
        }
      }
    },
  });
}

const SERVICE_COMMANDS: CommandDef[] = [
  command({
    name: "Get-Service",
    module: MGMT,
    kind: "Simulated",
    synopsis: "Gets the services on the computer the command runs on.",
    notes: "PowerShell 7 has no -ComputerName here. To read another computer's services use Invoke-Command -ComputerName NS-SQL01 { Get-Service }.",
    examples: [
      { code: "Get-Service | Where-Object Status -eq 'Stopped'", remarks: "Stopped services on NS-ADM01." },
      { code: "Invoke-Command -ComputerName NS-SQL01 { Get-Service MSSQL*, SQL* }", remarks: "SQL Server services on the database server." },
    ],
    params: [p.strs("Name", { position: 0, aliases: ["ServiceName"], pipelineByName: true }), p.strs("DisplayName"), p.strs("Exclude"), p.sw("DependentServices"), p.sw("RequiredServices")],
    process(ctx, params, input) {
      const w = world(ctx);
      const c = here(ctx);
      const all = servicesOf(w, c.id);
      let list: ServiceState[];
      if (params.Name === undefined && params.DisplayName === undefined && !input.hasInput) list = all;
      else list = servicesFrom(ctx, params, input.hasInput ? input.value : undefined, input.hasInput).map(([, s]) => s);
      const exclude = nameList(params.Exclude);
      if (exclude.length) list = list.filter((s) => !matchesAny(s.name, exclude));
      if (params.DependentServices || params.RequiredServices) {
        const related = new Set<string>();
        for (const s of list) for (const n of params.DependentServices ? s.dependents : (s.dependsOn ?? [])) related.add(n.toLowerCase());
        list = all.filter((s) => related.has(s.name.toLowerCase()));
      }
      for (const s of list) ctx.emit(serviceObject(w, c, s));
    },
  }),
  serviceControl("Start-Service", "start"),
  serviceControl("Stop-Service", "stop"),
  serviceControl("Restart-Service", "restart"),
  command({
    name: "Set-Service",
    module: MGMT,
    kind: "Simulated",
    synopsis: "Changes a service's startup type, or starts or stops it.",
    examples: [{ code: "Invoke-Command -ComputerName NS-PRT01 { Set-Service Spooler -StartupType Automatic -Status Running }", remarks: "Makes the spooler start with Windows and starts it now." }],
    params: [
      p.str("Name", { position: 0, mandatory: true, aliases: ["ServiceName", "SN"], pipelineByName: true }),
      p.str("StartupType", { validateSet: ["Automatic", "AutomaticDelayedStart", "Manual", "Disabled"], aliases: ["StartMode", "SM", "ST"] }),
      p.str("Status", { validateSet: ["Running", "Stopped"] }),
      p.sw("Force"),
      p.sw("PassThru"),
    ],
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    process(ctx, params) {
      const c = here(ctx);
      const name = toStr(params.Name);
      const s = servicesOf(world(ctx), c.id).find((x) => x.name.toLowerCase() === name.toLowerCase() || x.displayName.toLowerCase() === name.toLowerCase());
      if (!s) {
        ctx.writeError(ctx.error(`Service '${name}' was not found on computer '${c.cn}'.`, { category: "ObjectNotFound", errorId: "InvalidOperationException,Microsoft.PowerShell.Commands.SetServiceCommand", target: name }));
        return;
      }
      if (!ctx.shouldProcess(`${s.displayName} (${s.name})`, "Set-Service")) return;
      if (params.StartupType !== undefined) {
        const type = toStr(params.StartupType) === "AutomaticDelayedStart" ? "Automatic" : (toStr(params.StartupType) as "Automatic" | "Manual" | "Disabled");
        if (call(ctx, () => ctx.rt.engine.setServiceStartType(c.id, s.name, type, PS), { soft: true }) === undefined) return;
      }
      if (params.Status !== undefined) {
        const action = toStr(params.Status) === "Running" ? "start" : "stop";
        if (call(ctx, () => ctx.rt.engine.controlService(c.id, s.name, action, { ...PS, force: Boolean(params.Force) }), { soft: true }) === undefined) return;
      }
      if (params.PassThru) {
        const after = servicesOf(world(ctx), c.id).find((x) => x.name === s.name);
        if (after) ctx.emit(serviceObject(world(ctx), c, after));
      }
    },
  }),
  command({
    name: "Invoke-Command",
    module: MGMT,
    kind: "Simulated",
    synopsis: "Runs a script block on one or more computers over simulated PowerShell remoting (WinRM).",
    description:
      "The block runs in a fresh session on each computer: your variables and functions aren't there, so pass values with -ArgumentList or $using:name. Connecting needs the target online, WinRM running and allowed through its firewall from where you are, and 'Connect remotely' rights on its OU.",
    examples: [
      { code: "Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }", remarks: "Tests the database port from the application server's point of view." },
      { code: "$svc = 'Spooler'; Invoke-Command NS-PRT01 { Get-Service $using:svc }", remarks: "Passes a local variable into the remote block." },
    ],
    params: [p.objs("ComputerName", { position: 0, aliases: ["Cn"] }), p.block("ScriptBlock", { position: 1 }), p.objs("ArgumentList", { aliases: ["Args"] }), p.sw("HideComputerName"), p.int("ThrottleLimit")],
    process(ctx, params) {
      let block = params.ScriptBlock instanceof ScriptBlockValue ? params.ScriptBlock : undefined;
      let raw = params.ComputerName === undefined ? [] : asArray(params.ComputerName);
      if (!block && raw.length === 1 && raw[0] instanceof ScriptBlockValue) {
        block = raw[0];
        raw = [];
      }
      if (!block) {
        ctx.terminate(ctx.error("Cannot process command because of one or more missing mandatory parameters: ScriptBlock.", { category: "InvalidArgument", errorId: "MissingMandatoryParameter,Microsoft.PowerShell.Commands.InvokeCommandCommand" }));
      }
      const script = block as ScriptBlockValue;
      const args = params.ArgumentList === undefined ? [] : asArray(params.ArgumentList);
      const targets = raw.length === 0 ? [ctx.rt.computer] : raw.map((v) => toStr(v)).filter(Boolean);
      if (ctx.rt.engine.systemContext() && targets.some((t) => t.toLowerCase() !== ctx.rt.computer.toLowerCase())) {
        ctx.terminate(ctx.error(`Access is denied. This script runs as SYSTEM on ${ctx.rt.computer}; the computer account has no rights to open remote sessions to other computers.`, { category: "PermissionDenied", errorId: "AccessDenied,Microsoft.PowerShell.Commands.InvokeCommandCommand" }));
      }
      for (const name of targets) {
        const host = connect(ctx, name);
        if (isProblem(host)) {
          ctx.writeError(
            ctx.error(`[${name}] Connecting to remote server ${name} failed with the following error message : ${host.message} For more information, see the about_Remote_Troubleshooting Help topic.`, {
              category: "OpenError",
              errorId: `${host.kind === "denied" ? "AccessDenied" : host.kind === "notfound" ? "NetworkPathNotFound" : "WinRMOperationTimeout"},PSSessionStateBroken`,
              target: name,
            }),
          );
          continue;
        }
        const cn = host.cn;
        ctx.invokeRemote(script, cn, args, (value) => {
          if (value instanceof PSObject && !params.HideComputerName) {
            const copy = PSObject.from(Object.fromEntries(value.entries()), value.typeNames, { view: value.view, toStringValue: value.toStringValue });
            copy.set("PSComputerName", cn);
            copy.displayProperties = [...(value.displayProperties ?? value.names()), "PSComputerName"];
            ctx.emit(copy);
          } else ctx.emit(value);
        });
      }
    },
  }),
  command({
    name: "hostname",
    module: MGMT,
    kind: "Simulated",
    synopsis: "Shows the name of the computer the command runs on.",
    params: [],
    end(ctx) {
      ctx.emit(ctx.rt.computer);
    },
  }),
];

// ---------------------------------------------------------- connectivity
function maskOf(cidr: string | undefined): string {
  const bits = Number(cidr?.split("/")[1] ?? 24);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return [mask >>> 24, (mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255].join(".");
}

function latency(w: World, from: Endpoint, to: string | null): number {
  const a = subnetOf(w, from.ip)?.site;
  const b = to ? subnetOf(w, to)?.site : undefined;
  return a && b && a !== b ? 9 : 1;
}

const PORTS: Record<string, number> = { HTTP: 80, RDP: 3389, SMB: 445, WINRM: 5985 };

const NET_COMMANDS: CommandDef[] = [
  command({
    name: "Test-NetConnection",
    module: NET,
    kind: "Simulated",
    synopsis: "Tests name resolution, ping and a TCP port from the computer the command runs on.",
    notes: "Each test is recorded in the audit log (troubleshooting tickets look for it). A failed TCP test doesn't say why: check the target's services and firewall.",
    examples: [
      { code: "Test-NetConnection NS-FS01 -Port 445", remarks: "Can this computer reach SMB on the file server?" },
      { code: "Invoke-Command -ComputerName NS-APP01 { Test-NetConnection NS-SQL01 -Port 1433 }", remarks: "The same test from another computer's point of view." },
    ],
    params: [
      p.str("ComputerName", { position: 0, aliases: ["RemoteAddress", "cn"] }),
      p.int("Port", { aliases: ["RemotePort"] }),
      p.str("CommonTCPPort", { validateSet: ["HTTP", "RDP", "SMB", "WINRM"] }),
      p.str("InformationLevel", { validateSet: ["Detailed", "Quiet"] }),
    ],
    end(ctx, params) {
      const w = world(ctx);
      const target = params.ComputerName === undefined ? "internetbeacon.msedge.net" : toStr(params.ComputerName);
      const port = params.Port !== undefined ? toNumber(params.Port, true) : params.CommonTCPPort !== undefined ? PORTS[toStr(params.CommonTCPPort).toUpperCase()] : null;
      const c = here(ctx);
      const result = call(ctx, () => ctx.rt.engine.testNetConnection(c.id, target, port, PS));
      if (!result) return;
      const quiet = toStr(params.InformationLevel ?? "") === "Quiet";
      if (result.stage === "dns") {
        ctx.writeWarning(`Name resolution of ${target} failed`);
        if (quiet) ctx.emit(false);
        else ctx.emit(PSObject.from({ ComputerName: target, RemoteAddress: "", InterfaceAlias: "", SourceAddress: "", PingSucceeded: false }, ["TestNetConnectionResult"], { view: "list" }));
        return;
      }
      const source = hereEndpoint(ctx);
      if (port !== null && !result.tcpSucceeded) {
        if (!result.pingSucceeded) ctx.writeWarning(`Ping to ${result.remoteAddress} failed with status: TimedOut`);
        ctx.writeWarning(`TCP connect to (${result.remoteAddress} : ${port}) failed`);
      } else if (port === null && !result.pingSucceeded) ctx.writeWarning(`Ping to ${result.remoteAddress} failed with status: TimedOut`);
      if (quiet) {
        ctx.emit(port === null ? result.pingSucceeded : Boolean(result.tcpSucceeded));
        return;
      }
      const record: Record<string, unknown> = { ComputerName: target, RemoteAddress: result.remoteAddress };
      if (port !== null) record.RemotePort = port;
      record.InterfaceAlias = "Ethernet";
      record.SourceAddress = source.ip;
      if (port === null || !result.tcpSucceeded) {
        record.PingSucceeded = result.pingSucceeded;
        record.PingReplyDetails = result.pingSucceeded ? `${latency(w, source, result.remoteAddress)} ms` : "0 ms";
      }
      if (port !== null) record.TcpTestSucceeded = Boolean(result.tcpSucceeded);
      ctx.emit(PSObject.from(record, ["TestNetConnectionResult"], { view: "list" }));
    },
  }),
  command({
    name: "Test-Connection",
    module: MGMT,
    kind: "Simulated",
    synopsis: "Sends ICMP echo requests (ping) from the computer the command runs on.",
    examples: [{ code: "Test-Connection NS-PRT01 -Count 2", remarks: "Two pings to the print server." }],
    params: [p.strs("TargetName", { position: 0, mandatory: true, aliases: ["ComputerName", "Address"] }), p.int("Count"), p.sw("Quiet")],
    process(ctx, params) {
      const w = world(ctx);
      const c = here(ctx);
      const source = hereEndpoint(ctx);
      const count = params.Count === undefined ? 4 : Math.max(1, Math.min(20, toNumber(params.Count, true)));
      for (const target of nameList(params.TargetName)) {
        const result = call(ctx, () => ctx.rt.engine.testNetConnection(c.id, target, null, { ...PS, operation: "Test-Connection" }));
        if (!result) continue;
        if (result.stage === "dns") {
          ctx.writeError(ctx.error(`Testing connection to computer '${target}' failed: No such host is known.`, { category: "ResourceUnavailable", errorId: "TestConnectionException,Microsoft.PowerShell.Commands.TestConnectionCommand", target }));
          if (params.Quiet) ctx.emit(false);
          continue;
        }
        if (params.Quiet) {
          ctx.emit(result.pingSucceeded);
          continue;
        }
        for (let i = 1; i <= count; i += 1) {
          ctx.emit(
            PSObject.from(
              { Ping: i, Source: c.cn, Address: result.remoteAddress, Latency: result.pingSucceeded ? latency(w, source, result.remoteAddress) : 0, BufferSize: 32, Status: result.pingSucceeded ? "Success" : "TimedOut" },
              ["Microsoft.PowerShell.Commands.TestConnectionCommand+PingStatus"],
              { view: "table" },
            ),
          );
        }
      }
    },
  }),
  command({
    name: "Get-NetIPConfiguration",
    module: NET,
    kind: "Simulated",
    synopsis: "Shows the IPv4 address, gateway and DNS servers of the computer the command runs on.",
    params: [p.str("CimSession", { aliases: ["ComputerName"] })],
    end(ctx, params) {
      const w = world(ctx);
      const c = targetHost(ctx, params.CimSession);
      const subnet = subnetOf(w, c.ipv4);
      ctx.emit(
        PSObject.from(
          {
            ComputerName: c.cn,
            InterfaceAlias: "Ethernet",
            InterfaceIndex: 4,
            InterfaceDescription: "Microsoft Hyper-V Network Adapter",
            IPv4Address: c.ipv4 ?? "",
            IPv4DefaultGateway: subnet?.gateway ?? "",
            DNSServer: dnsServersOf(w, c).join(", "),
          },
          ["NetIPConfiguration"],
          { view: "list" },
        ),
      );
    },
  }),
  command({
    name: "ipconfig",
    module: NET,
    kind: "Simulated",
    synopsis: "Shows the IP configuration of the computer the command runs on (ipconfig, ipconfig /all, /flushdns, /registerdns).",
    params: [p.str("Option", { position: 0 })],
    end(ctx, params) {
      const w = world(ctx);
      const c = here(ctx);
      const option = toStr(params.Option ?? "").toLowerCase();
      if (option === "/flushdns") return void ctx.emit("Successfully flushed the DNS Resolver Cache.");
      if (option === "/registerdns") return void ctx.emit("Registration of the DNS resource records for all adapters of this computer has been initiated. Any errors will be reported in the Event Viewer in 15 minutes.");
      if (option && option !== "/all") {
        ctx.terminate(ctx.error(`Error: unrecognized or incomplete command line '${option}'. Use ipconfig, ipconfig /all, /flushdns or /registerdns.`, { category: "InvalidArgument", errorId: "IpconfigUsage" }));
      }
      const subnet = subnetOf(w, c.ipv4);
      const lines = ["", "Windows IP Configuration", ""];
      if (option === "/all") lines.push(`   Host Name . . . . . . . . . . . . : ${c.cn}`, `   Primary Dns Suffix  . . . . . . . : ${zoneName(w)}`, "");
      lines.push("Ethernet adapter Ethernet:", "", `   Connection-specific DNS Suffix  . : ${zoneName(w)}`);
      lines.push(`   IPv4 Address. . . . . . . . . . . : ${c.ipv4 ?? "0.0.0.0"}`, `   Subnet Mask . . . . . . . . . . . : ${maskOf(subnet?.cidr)}`, `   Default Gateway . . . . . . . . . : ${subnet?.gateway ?? ""}`);
      if (option === "/all") {
        const [first, ...rest] = dnsServersOf(w, c);
        lines.push(`   DNS Servers . . . . . . . . . . . : ${first ?? ""}`, ...rest.map((ip) => `                                       ${ip}`));
      }
      for (const line of lines) ctx.emit(line);
    },
  }),
];

function dnsServersOf(w: World, c: ComputerObject): string[] {
  const site = subnetOf(w, c.ipv4)?.site;
  return domainControllers(w)
    .sort((a, b) => Number(subnetOf(w, b.ipv4)?.site === site) - Number(subnetOf(w, a.ipv4)?.site === site))
    .map((dc) => dc.ipv4 ?? "")
    .filter(Boolean);
}

// -------------------------------------------------------------------- DNS
const RR_TYPE_NUMBER: Record<string, number> = { A: 1, NS: 2, CNAME: 5, SRV: 33 };

function dnsAnswer(w: World, r: DnsRecord): PSObject {
  const name = fqdn(w, r.name);
  if (r.type === "A") return PSObject.from({ Name: name, Type: "A", TTL: r.ttl, Section: "Answer", IPAddress: r.data }, ["Microsoft.DnsClient.Commands.DnsRecord_A"], { view: "table" });
  if (r.type === "SRV") {
    const [priority, weight, port, target] = r.data.split(/\s+/);
    return PSObject.from({ Name: name, Type: "SRV", TTL: r.ttl, Section: "Answer", NameTarget: target, Priority: Number(priority), Weight: Number(weight), Port: Number(port) }, ["Microsoft.DnsClient.Commands.DnsRecord_SRV"], { view: "table" });
  }
  return PSObject.from({ Name: name, Type: r.type, TTL: r.ttl, Section: "Answer", NameHost: r.data }, [`Microsoft.DnsClient.Commands.DnsRecord_${r.type === "NS" ? "NS" : "PTR"}`], { view: "table" });
}

function serverRecord(w: World, r: DnsRecord): PSObject {
  return PSObject.from(
    {
      HostName: r.name,
      RecordType: r.type,
      Type: RR_TYPE_NUMBER[r.type] ?? 0,
      Timestamp: r.dynamic ? new Date(r.created) : "0",
      TimeToLive: ttlText(r.ttl),
      RecordData: r.type === "A" ? r.data : `${r.data}.`,
      DistinguishedName: `DC=${r.name},DC=${zoneName(w)},cn=MicrosoftDNS,DC=DomainDnsZones,${w.domain.dn}`,
    },
    ["Microsoft.Management.Infrastructure.CimInstance#root/Microsoft/Windows/DNS/DnsServerResourceRecord"],
    { display: ["HostName", "RecordType", "Type", "Timestamp", "TimeToLive", "RecordData"], view: "table" },
  );
}

/** The DNS server a DnsServer cmdlet manages: -ComputerName, else the computer it runs on. */
function dnsServerHost(ctx: CmdContext, params: Params): ComputerObject {
  const name = params.ComputerName === undefined ? ctx.rt.computer : toStr(params.ComputerName);
  return call(ctx, () => ctx.rt.engine.dnsServerFor(world(ctx), name)) as ComputerObject;
}

function checkZone(ctx: CmdContext, params: Params, server: ComputerObject) {
  const zone = toStr(params.ZoneName);
  if (zone.toLowerCase() !== zoneName(world(ctx)).toLowerCase()) {
    ctx.terminate(ctx.error(`Failed to get the zone information for ${zone} on server ${server.cn}.`, { category: "ObjectNotFound", errorId: `WIN32 9601,${ctx.name}`, target: zone }));
  }
}

const DNS_COMMANDS: CommandDef[] = [
  command({
    name: "Resolve-DnsName",
    module: DNSC,
    kind: "Simulated",
    synopsis: "Looks up a name in DNS from the computer the command runs on.",
    examples: [
      { code: "Resolve-DnsName NS-PRT01", remarks: "The address clients are given for the print server." },
      { code: "Resolve-DnsName _ldap._tcp.northstar.test -Type SRV", remarks: "Domain controllers registered for LDAP." },
    ],
    params: [p.str("Name", { position: 0, mandatory: true }), p.str("Type", { position: 1, validateSet: ["A", "A_AAAA", "CNAME", "SRV", "NS", "ANY"] }), p.str("Server")],
    end(ctx, params) {
      const w = world(ctx);
      const name = toStr(params.Name);
      const source = hereEndpoint(ctx);
      const typeText = toStr(params.Type ?? "A_AAAA").toUpperCase();
      const type = (typeText === "A_AAAA" ? "A" : typeText) as "A" | "CNAME" | "SRV" | "NS" | "ANY";
      const fail = (timeout: boolean) =>
        ctx.writeError(
          ctx.error(`${name} : ${timeout ? "This operation returned because the timeout period expired" : "DNS name does not exist"}`, {
            category: timeout ? "OperationTimeout" : "ResourceUnavailable",
            errorId: `${timeout ? "ERROR_TIMEOUT" : "DNS_ERROR_RCODE_NAME_ERROR"},Microsoft.DnsClient.Commands.ResolveDnsName`,
            target: name,
          }),
        );
      if (params.Server !== undefined) {
        const server = computerByName(w, toStr(params.Server)) ?? (isIpv4(toStr(params.Server)) ? Object.values(w.computers).find((c) => c.ipv4 === toStr(params.Server)) : undefined);
        if (!server || server.role !== "DomainController" || !dnsServerAnswers(w, server, source)) return fail(true);
      }
      if (isIpv4(name)) return fail(false);
      const result = resolveName(w, name, source, type);
      if (!result.ok) return fail(result.error === "timeout");
      for (const r of result.answers) ctx.emit(dnsAnswer(w, r));
    },
  }),
  command({
    name: "Get-DnsServerZone",
    module: DNSS,
    kind: "Simulated",
    synopsis: "Lists the zones on a DNS server.",
    params: [p.str("Name", { position: 0, aliases: ["ZoneName"] }), p.str("ComputerName")],
    end(ctx, params) {
      const w = world(ctx);
      dnsServerHost(ctx, params);
      for (const z of w.dnsZones) {
        if (params.Name !== undefined && toStr(params.Name).toLowerCase() !== z.name.toLowerCase()) continue;
        ctx.emit(PSObject.from({ ZoneName: z.name, ZoneType: "Primary", IsAutoCreated: false, IsDsIntegrated: z.adIntegrated, IsReverseLookupZone: false, IsSigned: false, DynamicUpdate: z.dynamicUpdate }, ["DnsServerZone"], { display: ["ZoneName", "ZoneType", "IsAutoCreated", "IsDsIntegrated", "IsReverseLookupZone", "IsSigned"], view: "table" }));
      }
    },
  }),
  command({
    name: "Get-DnsServerResourceRecord",
    module: DNSS,
    kind: "Simulated",
    synopsis: "Lists records in a zone on a DNS server (static and dynamic).",
    examples: [{ code: "Get-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -ComputerName NS-DC01", remarks: "A Timestamp of 0 means a static record that dynamic updates can't change." }],
    params: [p.str("ZoneName", { position: 0, mandatory: true }), p.str("Name", { position: 1 }), p.str("RRType", { validateSet: ["A", "CNAME", "SRV", "NS"] }), p.str("ComputerName")],
    end(ctx, params) {
      const w = world(ctx);
      const server = dnsServerHost(ctx, params);
      checkZone(ctx, params, server);
      const name = params.Name === undefined ? null : (relativeName(w, toStr(params.Name)) ?? toStr(params.Name).toLowerCase());
      const type = params.RRType === undefined ? null : toStr(params.RRType).toUpperCase();
      const records = dnsRecords(w).filter((r) => (name === null || r.name === name) && (type === null || r.type === type));
      if (records.length === 0 && name !== null) {
        ctx.writeError(ctx.error(`Failed to get ${name} record in ${zoneName(w)} zone on ${server.cn} server.`, { category: "ObjectNotFound", errorId: "WIN32 9714,Get-DnsServerResourceRecord", target: name }));
        return;
      }
      for (const r of records.sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))) ctx.emit(serverRecord(w, r));
    },
  }),
  command({
    name: "Add-DnsServerResourceRecordA",
    module: DNSS,
    kind: "Simulated",
    synopsis: "Adds a static host (A) record to a zone.",
    notes: "Needs 'Manage DNS records' (Infrastructure-Admins or Domain Admins). A static record stops the computer updating its own record.",
    examples: [{ code: "Add-DnsServerResourceRecordA -ZoneName northstar.test -Name intranet -IPv4Address 10.10.10.30 -ComputerName NS-DC01", remarks: "Adds intranet.northstar.test." }],
    params: [p.str("ZoneName", { mandatory: true }), p.str("Name", { mandatory: true }), p.str("IPv4Address", { mandatory: true }), p.obj("TimeToLive"), p.str("ComputerName"), p.sw("PassThru"), p.sw("CreatePtr"), p.sw("AllowUpdateAny")],
    supportsShouldProcess: true,
    confirmImpact: "Low",
    end(ctx, params) {
      const server = dnsServerHost(ctx, params);
      checkZone(ctx, params, server);
      if (!ctx.shouldProcess(`${toStr(params.Name)} -> ${toStr(params.IPv4Address)}`, "Add-DnsServerResourceRecordA")) return;
      const record = call(ctx, () => ctx.rt.engine.addDnsRecord({ name: toStr(params.Name), type: "A", data: toStr(params.IPv4Address), ttl: seconds(ctx, params.TimeToLive), server: server.cn }, PS));
      if (record && params.PassThru && !("whatIf" in record)) ctx.emit(serverRecord(world(ctx), record));
    },
  }),
  command({
    name: "Add-DnsServerResourceRecordCName",
    module: DNSS,
    kind: "Simulated",
    synopsis: "Adds an alias (CNAME) record to a zone.",
    params: [p.str("ZoneName", { mandatory: true }), p.str("Name", { mandatory: true }), p.str("HostNameAlias", { mandatory: true }), p.obj("TimeToLive"), p.str("ComputerName"), p.sw("PassThru")],
    supportsShouldProcess: true,
    confirmImpact: "Low",
    end(ctx, params) {
      const server = dnsServerHost(ctx, params);
      checkZone(ctx, params, server);
      if (!ctx.shouldProcess(`${toStr(params.Name)} -> ${toStr(params.HostNameAlias)}`, "Add-DnsServerResourceRecordCName")) return;
      const record = call(ctx, () => ctx.rt.engine.addDnsRecord({ name: toStr(params.Name), type: "CNAME", data: toStr(params.HostNameAlias), ttl: seconds(ctx, params.TimeToLive), server: server.cn }, PS));
      if (record && params.PassThru && !("whatIf" in record)) ctx.emit(serverRecord(world(ctx), record));
    },
  }),
  command({
    name: "Remove-DnsServerResourceRecord",
    module: DNSS,
    kind: "Simulated",
    synopsis: "Removes records from a zone (use -Force to skip the confirmation).",
    examples: [{ code: "Remove-DnsServerResourceRecord -ZoneName northstar.test -Name ns-prt01 -RRType A -RecordData 10.10.20.40 -ComputerName NS-DC01 -Force", remarks: "Removes one stale A record." }],
    params: [p.str("ZoneName", { mandatory: true }), p.str("Name", { mandatory: true }), p.str("RRType", { mandatory: true, validateSet: ["A", "CNAME", "SRV", "NS"] }), p.str("RecordData"), p.str("ComputerName"), p.sw("Force")],
    supportsShouldProcess: true,
    confirmImpact: "High",
    end(ctx, params) {
      const w = world(ctx);
      const server = dnsServerHost(ctx, params);
      checkZone(ctx, params, server);
      const name = relativeName(w, toStr(params.Name)) ?? toStr(params.Name).toLowerCase();
      const type = toStr(params.RRType).toUpperCase();
      const data = params.RecordData === undefined ? null : toStr(params.RecordData).replace(/\.$/, "").toLowerCase();
      const matches = dnsRecords(w).filter((r) => r.name === name && r.type === type && (data === null || r.data === data));
      if (matches.length === 0) {
        ctx.terminate(ctx.error(`Failed to find ${type} record ${name}${data ? ` with data ${data}` : ""} in zone ${zoneName(w)} on server ${server.cn}.`, { category: "ObjectNotFound", errorId: "WIN32 9714,Remove-DnsServerResourceRecord", target: name }));
      }
      for (const r of matches) {
        const target = `${r.type} ${fqdn(w, r.name)} -> ${r.data}`;
        const go = params.Force && !ctx.bound.has("WhatIf") ? true : ctx.shouldProcess(target, "Remove-DnsServerResourceRecord");
        if (!go) continue;
        call(ctx, () => ctx.rt.engine.removeDnsRecord(r.id, PS, server.cn), { soft: true });
      }
    },
  }),
];

// ---------------------------------------------------------------- firewall
const RULE_TYPE = "Microsoft.Management.Infrastructure.CimInstance#root/standardcimv2/MSFT_NetFirewallRule";

function ruleObject(c: ComputerObject, r: EffectiveRule): PSObject {
  return PSObject.from(
    {
      Name: r.id,
      DisplayName: r.displayName,
      Description: "",
      DisplayGroup: r.group,
      Group: r.group,
      Enabled: r.enabled ? "True" : "False",
      Profile: "Any",
      Direction: r.direction,
      Action: r.action,
      PrimaryStatus: "OK",
      Status: "The rule was parsed successfully from the store. (65536)",
      PolicyStoreSource: "PersistentStore",
      PSComputerName: c.cn,
    },
    [RULE_TYPE],
    { display: ["Name", "DisplayName", "DisplayGroup", "Enabled", "Profile", "Direction", "Action", "PrimaryStatus", "PolicyStoreSource"], view: "list" },
  );
}

/** Rules selected by -Name / -DisplayName (wildcards) or piped rule objects, on the -CimSession computer. */
function selectRules(ctx: CmdContext, params: Params, input: { value: unknown; hasInput: boolean }): [ComputerObject, EffectiveRule][] {
  const w = world(ctx);
  if (input.hasInput || params.InputObject !== undefined) {
    const items = input.hasInput ? (isEnumerable(input.value) ? enumerate(input.value) : [input.value]) : asArray(params.InputObject);
    const out: [ComputerObject, EffectiveRule][] = [];
    for (const item of items) {
      if (!(item instanceof PSObject)) continue;
      const c = computerByName(w, toStr(item.get("PSComputerName") ?? ctx.rt.computer)) ?? here(ctx);
      const rule = firewallRulesOf(w, c.id).find((r) => r.id === toStr(item.get("Name")));
      if (rule) out.push([c, rule]);
    }
    return out;
  }
  const c = targetHost(ctx, params.CimSession);
  const names = nameList(params.Name);
  const displays = nameList(params.DisplayName);
  const groups = nameList(params.DisplayGroup);
  const rules = firewallRulesOf(w, c.id).filter(
    (r) =>
      (names.length === 0 || matchesAny(r.id, names)) &&
      (displays.length === 0 || matchesAny(r.displayName, displays)) &&
      (groups.length === 0 || matchesAny(r.group, groups)) &&
      (params.Enabled === undefined || (r.enabled ? "True" : "False") === toStr(params.Enabled)) &&
      (params.Direction === undefined || r.direction.toLowerCase() === toStr(params.Direction).toLowerCase()) &&
      (params.Action === undefined || ctx.name !== "Get-NetFirewallRule" || r.action.toLowerCase() === toStr(params.Action).toLowerCase()),
  );
  const asked = [...names, ...displays];
  if (rules.length === 0 && asked.length > 0 && !asked.some(hasWildcard)) {
    ctx.writeError(ctx.error(`No MSFT_NetFirewallRule objects found with property '${names.length ? "Name" : "DisplayName"}' equal to '${asked[0]}'. Verify the value of the property and retry.`, { category: "ObjectNotFound", errorId: `CmdletizationQuery_NotFound_${names.length ? "Name" : "DisplayName"},${ctx.name}`, target: asked[0] }));
  }
  return rules.map((r) => [c, r]);
}

const ruleSelectors = () => [p.strs("DisplayName", { position: 0 }), p.strs("Name", { aliases: ["ID"] }), p.strs("DisplayGroup"), p.objs("InputObject", { pipeline: true }), p.str("CimSession", { aliases: ["ComputerName"] })];

function toggleRule(name: "Enable-NetFirewallRule" | "Disable-NetFirewallRule", enabled: boolean): CommandDef {
  return command({
    name,
    module: NETSEC,
    kind: "Simulated",
    synopsis: `${enabled ? "Enables" : "Disables"} Windows Defender Firewall rules on a computer (-CimSession).`,
    notes: "Needs 'Manage firewall rules' on the computer's OU.",
    examples: [{ code: `${name} -DisplayName 'SQL Server (TCP-In)' -CimSession NS-SQL01`, remarks: `${enabled ? "Enables" : "Disables"} the rule on the database server.` }],
    params: [...ruleSelectors(), p.sw("PassThru")],
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    process(ctx, params, input) {
      for (const [c, r] of selectRules(ctx, params, input)) {
        if (!ctx.shouldProcess(`${c.cn}: ${r.displayName}`, name)) continue;
        const result = call(ctx, () => ctx.rt.engine.setFirewallRule(c.id, r.id, { enabled }, PS), { soft: true });
        if (result && params.PassThru && !("whatIf" in result)) ctx.emit(ruleObject(c, result));
      }
    },
  });
}

const FIREWALL_COMMANDS: CommandDef[] = [
  command({
    name: "Get-NetFirewallRule",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Lists Windows Defender Firewall rules on a computer (-CimSession for another computer).",
    notes: "Ports and addresses are on the filters: pipe a rule to Get-NetFirewallPortFilter or Get-NetFirewallAddressFilter.",
    examples: [
      { code: "Get-NetFirewallRule -CimSession NS-SQL01 -Enabled False", remarks: "Disabled rules on the database server." },
      { code: "Get-NetFirewallRule -DisplayName 'SQL*' -CimSession NS-SQL01 | Get-NetFirewallPortFilter", remarks: "Which ports the SQL rules open." },
    ],
    params: [...ruleSelectors(), p.str("Enabled", { validateSet: ["True", "False"] }), p.str("Direction", { validateSet: ["Inbound", "Outbound"] }), p.str("Action", { validateSet: ["Allow", "Block"] }), p.sw("All")],
    process(ctx, params, input) {
      for (const [c, r] of selectRules(ctx, params, input)) ctx.emit(ruleObject(c, r));
    },
  }),
  command({
    name: "Get-NetFirewallPortFilter",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Shows the protocol and ports of firewall rules piped to it.",
    params: [p.objs("AssociatedNetFirewallRule", { pipeline: true, aliases: ["InputObject"] })],
    process(ctx, _params, input) {
      for (const [, r] of selectRules(ctx, {}, input)) {
        ctx.emit(PSObject.from({ Protocol: r.protocol, LocalPort: r.localPorts, RemotePort: "Any", IcmpType: r.protocol === "ICMPv4" ? "8" : "Any", DynamicTarget: "Any" }, ["MSFT_NetProtocolPortFilter"], { view: "list" }));
      }
    },
  }),
  command({
    name: "Get-NetFirewallAddressFilter",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Shows the remote addresses firewall rules piped to it apply to.",
    params: [p.objs("AssociatedNetFirewallRule", { pipeline: true, aliases: ["InputObject"] })],
    process(ctx, _params, input) {
      for (const [, r] of selectRules(ctx, {}, input)) ctx.emit(PSObject.from({ LocalAddress: "Any", RemoteAddress: r.remoteAddress }, ["MSFT_NetAddressFilter"], { view: "list" }));
    },
  }),
  toggleRule("Enable-NetFirewallRule", true),
  toggleRule("Disable-NetFirewallRule", false),
  command({
    name: "Set-NetFirewallRule",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Changes whether a firewall rule is enabled, its action or the remote addresses it allows.",
    examples: [{ code: "Set-NetFirewallRule -DisplayName 'SQL Server (TCP-In)' -RemoteAddress 10.10.10.0/24 -CimSession NS-SQL01", remarks: "Limits the rule to the server subnet." }],
    params: [...ruleSelectors(), p.str("Enabled", { validateSet: ["True", "False"] }), p.str("Action", { validateSet: ["Allow", "Block"] }), p.strs("RemoteAddress"), p.sw("PassThru")],
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    process(ctx, params, input) {
      const changes = {
        ...(params.Enabled !== undefined ? { enabled: toStr(params.Enabled) === "True" } : {}),
        ...(params.Action !== undefined ? { action: toStr(params.Action) as "Allow" | "Block" } : {}),
        ...(params.RemoteAddress !== undefined ? { remoteAddress: nameList(params.RemoteAddress).join(",") } : {}),
      };
      for (const [c, r] of selectRules(ctx, { ...params, Enabled: undefined, Action: undefined }, input)) {
        if (!ctx.shouldProcess(`${c.cn}: ${r.displayName}`, "Set-NetFirewallRule")) continue;
        const result = call(ctx, () => ctx.rt.engine.setFirewallRule(c.id, r.id, changes, PS), { soft: true });
        if (result && params.PassThru && !("whatIf" in result)) ctx.emit(ruleObject(c, result));
      }
    },
  }),
  command({
    name: "New-NetFirewallRule",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Creates an inbound Windows Defender Firewall rule on a computer.",
    examples: [{ code: "New-NetFirewallRule -DisplayName 'HR app SQL' -Direction Inbound -Protocol TCP -LocalPort 1433 -RemoteAddress 10.10.10.30 -Action Allow -CimSession NS-SQL01", remarks: "Allows only the application server to reach SQL Server." }],
    params: [
      p.str("DisplayName", { mandatory: true }),
      p.str("Name", { aliases: ["ID"] }),
      p.str("Direction", { validateSet: ["Inbound", "Outbound"] }),
      p.str("Protocol", { validateSet: ["TCP", "UDP", "ICMPv4", "Any"] }),
      p.strs("LocalPort"),
      p.strs("RemoteAddress"),
      p.str("Action", { validateSet: ["Allow", "Block"] }),
      p.str("Enabled", { validateSet: ["True", "False"] }),
      p.str("Group"),
      p.str("CimSession", { aliases: ["ComputerName"] }),
    ],
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    end(ctx, params) {
      if (toStr(params.Direction ?? "Inbound") === "Outbound") {
        ctx.terminate(ctx.error("Outbound rules aren't modelled in Northstar Labs: outbound traffic is always allowed.", { category: "NotImplemented", errorId: "OutboundNotSupported" }));
      }
      const c = targetHost(ctx, params.CimSession);
      if (!ctx.shouldProcess(`${c.cn}: ${toStr(params.DisplayName)}`, "New-NetFirewallRule")) return;
      const rule = call(ctx, () =>
        ctx.rt.engine.createFirewallRule(
          c.id,
          {
            displayName: toStr(params.DisplayName),
            name: params.Name === undefined ? undefined : toStr(params.Name),
            protocol: (toStr(params.Protocol ?? "Any") as "TCP" | "UDP" | "ICMPv4" | "Any"),
            localPorts: params.LocalPort === undefined ? "Any" : nameList(params.LocalPort).join(","),
            remoteAddress: params.RemoteAddress === undefined ? "Any" : nameList(params.RemoteAddress).join(","),
            action: (toStr(params.Action ?? "Allow") as "Allow" | "Block"),
            enabled: toStr(params.Enabled ?? "True") === "True",
            group: params.Group === undefined ? "" : toStr(params.Group),
          },
          PS,
        ),
      );
      if (rule && !("whatIf" in rule)) ctx.emit(ruleObject(c, rule));
    },
  }),
  command({
    name: "Remove-NetFirewallRule",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Deletes Windows Defender Firewall rules on a computer.",
    params: ruleSelectors(),
    supportsShouldProcess: true,
    confirmImpact: "Medium",
    process(ctx, params, input) {
      for (const [c, r] of selectRules(ctx, params, input)) {
        if (!ctx.shouldProcess(`${c.cn}: ${r.displayName}`, "Remove-NetFirewallRule")) continue;
        call(ctx, () => ctx.rt.engine.removeFirewallRule(c.id, r.id, PS), { soft: true });
      }
    },
  }),
  command({
    name: "Get-NetFirewallProfile",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Shows whether Windows Defender Firewall is on (the lab models one setting for all profiles).",
    params: [p.strs("Name", { position: 0, aliases: ["Profile"] }), p.sw("All"), p.str("CimSession", { aliases: ["ComputerName"] })],
    end(ctx, params) {
      const c = targetHost(ctx, params.CimSession);
      const on = firewallEnabled(world(ctx), c.id);
      const names = params.Name === undefined ? ["Domain", "Private", "Public"] : nameList(params.Name);
      for (const name of names) ctx.emit(PSObject.from({ Name: name, Enabled: on ? "True" : "False", DefaultInboundAction: "Block", DefaultOutboundAction: "Allow", PSComputerName: c.cn }, ["MSFT_NetFirewallProfile"], { display: ["Name", "Enabled", "DefaultInboundAction", "DefaultOutboundAction"], view: "list" }));
    },
  }),
  command({
    name: "Set-NetFirewallProfile",
    module: NETSEC,
    kind: "Simulated",
    synopsis: "Turns Windows Defender Firewall on or off on a computer.",
    params: [p.strs("Profile", { position: 0, aliases: ["Name"] }), p.str("Enabled", { mandatory: true, validateSet: ["True", "False"] }), p.str("CimSession", { aliases: ["ComputerName"] })],
    supportsShouldProcess: true,
    confirmImpact: "High",
    end(ctx, params) {
      const c = targetHost(ctx, params.CimSession);
      const on = toStr(params.Enabled) === "True";
      if (!ctx.shouldProcess(`${c.cn}: ${nameList(params.Profile ?? ["Domain", "Private", "Public"]).join(", ")}`, `Set-NetFirewallProfile -Enabled ${on}`)) return;
      call(ctx, () => ctx.rt.engine.setFirewallProfile(c.id, on, PS));
    },
  }),
];

// ----------------------------------------------------------------- events
function eventObject(e: RenderedEvent): PSObject {
  return PSObject.from(
    { TimeCreated: new Date(e.at), Id: e.id, LevelDisplayName: e.level, Message: e.message, ProviderName: e.providerName, LogName: e.logName, MachineName: e.machineName, Level: e.levelValue, RecordId: e.seq },
    ["System.Diagnostics.Eventing.Reader.EventLogRecord"],
    { display: ["TimeCreated", "Id", "LevelDisplayName", "Message"], view: "table" },
  );
}

function hashValues(table: PSHashtable, key: string): unknown[] | undefined {
  for (const [k, v] of table.entries()) if (toStr(k).toLowerCase() === key.toLowerCase()) return asArray(v);
  return undefined;
}

const EVENT_COMMANDS: CommandDef[] = [
  command({
    name: "Get-WinEvent",
    module: DIAG,
    kind: "Simulated",
    synopsis: "Reads event logs on a computer (System, Application, Security, the firewall log and the DNS server audit log).",
    examples: [
      { code: "Get-WinEvent -LogName System -MaxEvents 10 -ComputerName NS-SQL01", remarks: "Recent system events on the database server." },
      { code: "Get-WinEvent -ComputerName NS-DC01 -FilterHashtable @{ LogName = 'Security'; Id = 4740 }", remarks: "Account lockouts recorded on the PDC emulator." },
    ],
    params: [p.strs("LogName", { position: 0 }), p.int("MaxEvents"), p.hash("FilterHashtable"), p.str("ComputerName"), p.strs("ListLog"), p.sw("Oldest")],
    end(ctx, params) {
      const w = world(ctx);
      const c = params.ComputerName === undefined ? here(ctx) : targetHost(ctx, params.ComputerName, { needsWinRM: false });
      if (params.ListLog !== undefined) {
        const patterns = nameList(params.ListLog);
        const all = eventsFor(w, c.id);
        for (const log of EVENT_LOGS.filter((l) => matchesAny(l, patterns))) {
          ctx.emit(PSObject.from({ LogMode: "Circular", MaximumSizeInBytes: 20971520, RecordCount: all.filter((e) => e.logName === log).length, LogName: log }, ["System.Diagnostics.Eventing.Reader.EventLogConfiguration"], { view: "table" }));
        }
        return;
      }
      const filter = params.FilterHashtable instanceof PSHashtable ? params.FilterHashtable : null;
      const logs = filter ? (hashValues(filter, "LogName") ?? []).map((v) => toStr(v)) : nameList(params.LogName);
      if (logs.length === 0) {
        ctx.terminate(ctx.error("Specify -LogName or -FilterHashtable @{ LogName = '...' }.", { category: "InvalidArgument", errorId: "LogNameRequired" }));
      }
      for (const log of logs) {
        if (!EVENT_LOGS.some((l) => matchesAny(l, [log]))) {
          ctx.writeError(ctx.error(`There is not an event log on the ${c.cn} computer that matches "${log}".`, { category: "ObjectNotFound", errorId: "NoMatchingLogsFound,Microsoft.PowerShell.Commands.GetWinEventCommand", target: log }));
        }
      }
      let events = eventsFor(w, c.id).filter((e) => logs.some((l) => matchesAny(e.logName, [l])));
      if (filter) {
        const ids = hashValues(filter, "Id")?.map((v) => toNumber(v, true));
        const levels = hashValues(filter, "Level")?.map((v) => toNumber(v, true));
        const providers = hashValues(filter, "ProviderName")?.map((v) => toStr(v));
        const start = hashValues(filter, "StartTime")?.[0];
        const endTime = hashValues(filter, "EndTime")?.[0];
        if (ids) events = events.filter((e) => ids.includes(e.id));
        if (levels) events = events.filter((e) => levels.includes(e.levelValue));
        if (providers) events = events.filter((e) => matchesAny(e.providerName, providers));
        if (start instanceof Date) events = events.filter((e) => Date.parse(e.at) >= start.getTime());
        if (endTime instanceof Date) events = events.filter((e) => Date.parse(e.at) <= endTime.getTime());
      }
      if (params.Oldest) events = events.slice().reverse();
      if (params.MaxEvents !== undefined) events = events.slice(0, Math.max(0, toNumber(params.MaxEvents, true)));
      if (events.length === 0) {
        ctx.writeError(ctx.error("No events were found that match the specified selection criteria.", { category: "ObjectNotFound", errorId: "NoMatchingEventsFound,Microsoft.PowerShell.Commands.GetWinEventCommand" }));
        return;
      }
      for (const e of events) ctx.emit(eventObject(e));
    },
  }),
];

// ------------------------------------------------------ AD DCs and lab
const FSMO = ["SchemaMaster", "DomainNamingMaster", "PDCEmulator", "RIDMaster", "InfrastructureMaster"];

function dcObject(w: World, dc: ComputerObject): PSObject {
  const isPdc = pdc(w)?.id === dc.id;
  return PSObject.from(
    {
      Name: dc.cn,
      HostName: dc.dnsHostName,
      IPv4Address: dc.ipv4 ?? "",
      Site: subnetOf(w, dc.ipv4)?.site ?? "Default-First-Site-Name",
      Domain: w.domain.dnsRoot,
      Forest: w.domain.dnsRoot,
      IsGlobalCatalog: true,
      IsReadOnly: false,
      OperatingSystem: dc.os,
      OperationMasterRoles: isPdc ? FSMO : [],
      Enabled: dc.enabled,
      LdapPort: 389,
      ComputerObjectDN: `CN=${dc.cn},OU=Domain Controllers,${w.domain.dn}`,
    },
    ["Microsoft.ActiveDirectory.Management.ADDomainController"],
    { view: "list" },
  );
}

const LAB_INFRA_COMMANDS: CommandDef[] = [
  command({
    name: "Get-ADDomainController",
    module: "Northstar.ActiveDirectory",
    kind: "Simulated",
    synopsis: "Gets domain controllers, or finds one the way Windows does (-Discover: DNS SRV lookup, then a reachable DC).",
    examples: [
      { code: "Get-ADDomainController -Filter *", remarks: "Both domain controllers (needs AD Web Services)." },
      { code: "Get-ADDomainController -Discover -Service KDC", remarks: "Which DC this computer would use for Kerberos right now." },
    ],
    params: [p.str("Identity", { position: 0 }), p.obj("Filter"), p.sw("Discover"), p.strs("Service"), p.str("Server")],
    end(ctx, params) {
      const w = world(ctx);
      const source = hereEndpoint(ctx);
      if (params.Discover) {
        const wants = nameList(params.Service).map((s) => s.toLowerCase());
        const purpose = wants.includes("kdc") ? "kerberos" : wants.includes("adws") ? "adws" : "ldap";
        const found = locateDomainController(w, source, purpose);
        if (!found.dc) ctx.terminate(ctx.error(`Directory object not found: ${found.reason}`, { category: "ObjectNotFound", errorId: "ActiveDirectoryCmdlet:Microsoft.ActiveDirectory.Management.ADServerDownException,Microsoft.ActiveDirectory.Management.Commands.GetADDomainController", exceptionType: "Microsoft.ActiveDirectory.Management.ADServerDownException" }));
        ctx.emit(dcObject(w, found.dc as ComputerObject));
        return;
      }
      const located = locateDomainController(w, source, "adws", params.Server === undefined ? undefined : toStr(params.Server));
      if (!located.dc) {
        ctx.terminate(ctx.error("Unable to contact the server. This may be because this server does not exist, it is currently down, or it does not have the Active Directory Web Services running.", { category: "ResourceUnavailable", errorId: "ActiveDirectoryServer:0,Microsoft.ActiveDirectory.Management.Commands.GetADDomainController", exceptionType: "Microsoft.ActiveDirectory.Management.ADServerDownException" }));
      }
      const dcs = domainControllers(w);
      if (params.Identity !== undefined) {
        const dc = dcs.find((d) => d.cn.toLowerCase() === toStr(params.Identity).toLowerCase() || d.dnsHostName === toStr(params.Identity).toLowerCase());
        if (!dc) ctx.terminate(ctx.error(`Cannot find an object with identity: '${toStr(params.Identity)}' under: '${w.domain.dn}'.`, { category: "ObjectNotFound", errorId: "ActiveDirectoryCmdlet:Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException", exceptionType: "Microsoft.ActiveDirectory.Management.ADIdentityNotFoundException" }));
        ctx.emit(dcObject(w, dc as ComputerObject));
        return;
      }
      if (params.Filter === undefined) {
        ctx.emit(dcObject(w, located.dc as ComputerObject));
        return;
      }
      for (const dc of dcs) ctx.emit(dcObject(w, dc));
    },
  }),
  command({
    name: "Test-LabDevice",
    module: LAB,
    kind: "Simulated",
    synopsis: "Runs device diagnostics: network, DNS registration, services, service accounts, firewall and application dependencies.",
    notes: "Each run is recorded in the audit log. Lab-only command: real Windows spreads these checks across many tools.",
    examples: [{ code: "Test-LabDevice NS-SQL01", remarks: "Health checks for the database server." }],
    params: [p.strs("ComputerName", { position: 0 })],
    end(ctx, params) {
      const w = world(ctx);
      const names = params.ComputerName === undefined ? [ctx.rt.computer] : nameList(params.ComputerName);
      for (const name of names) {
        const c = computerByName(w, name);
        if (!c) {
          ctx.writeError(ctx.error(`Cannot find a computer named '${name}'.`, { category: "ObjectNotFound", errorId: "ComputerNotFound", target: name }));
          continue;
        }
        const result = call(ctx, () => ctx.rt.engine.diagnose(c.id, PS), { soft: true }) ?? diagnoseComputer(w, c.id, ctx.rt.engine.now());
        const errors = result.findings.filter((f) => f.severity === "error").length;
        const warnings = result.findings.filter((f) => f.severity === "warning").length;
        const colour = result.status === "Healthy" ? "Green" : result.status === "Degraded" ? "Yellow" : "Red";
        ctx.writeHost(`${c.cn}: ${result.status} (${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"})`, { fg: colour });
        for (const f of result.findings) {
          ctx.emit(PSObject.from({ ComputerName: c.cn, Check: f.check, Result: f.severity === "ok" ? "OK" : f.severity === "warning" ? "Warning" : "Error", Detail: f.detail }, ["NorthstarLab.DeviceFinding"], { display: ["Check", "Result", "Detail"], view: "table" }));
        }
      }
    },
  }),
];

export const INFRA_COMMANDS: CommandDef[] = [...SERVICE_COMMANDS, ...NET_COMMANDS, ...DNS_COMMANDS, ...FIREWALL_COMMANDS, ...EVENT_COMMANDS, ...LAB_INFRA_COMMANDS];
