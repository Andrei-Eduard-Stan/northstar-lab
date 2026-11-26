// Simulated authentication and file-share authorisation. Both evaluate the
// modelled account state, group nesting and ACLs; nothing here is random.

import { accountState, getObject, groupByRid, RID, transitiveGroups, WELL_KNOWN_SIDS } from "./directory";
import { locateDomainController, STAGE_TEXT, testConnection, userEndpoint } from "./infra";
import type { AccessLevel, AceEntry, FileShare, NtfsRight, ShareRight, World } from "./types";

export interface SignInCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SignInEvaluation {
  userId: string;
  sam: string;
  result: "Success" | "Failure";
  status: string;
  reason: string;
  checks: SignInCheck[];
}

/**
 * Would this account be able to sign in right now? Mirrors the order a domain
 * controller evaluates account restrictions, with the NTSTATUS sub-status a
 * 4625 event would carry. It evaluates; it does not count as a logon attempt.
 */
export function evaluateSignIn(world: World, userId: string, nowMs: number, options: { requireLogonServer?: boolean } = {}): SignInEvaluation {
  const user = world.users[userId];
  if (!user) {
    return {
      userId,
      sam: userId,
      result: "Failure",
      status: "0xC0000064",
      reason: "The account does not exist.",
      checks: [{ name: "Account exists", passed: false, detail: "No such user." }],
    };
  }
  const state = accountState(world, user, nowMs);
  const requireDc = options.requireLogonServer !== false;
  const source = userEndpoint(world, user.id);
  const dc = requireDc ? locateDomainController(world, source, "kerberos") : null;
  const noLogonServer = requireDc && !dc?.dc;
  const checks: SignInCheck[] = [
    { name: "Account exists", passed: true, detail: user.sam },
    ...(requireDc ? [{ name: "Logon server available", passed: !noLogonServer, detail: dc?.dc ? `${dc.dc.cn} answers Kerberos for ${source.label}` : (dc?.reason ?? "") }] : []),
    { name: "Account enabled", passed: user.enabled, detail: user.enabled ? "Enabled" : "Disabled" },
    {
      name: "Not locked out",
      passed: !state.lockedOut,
      detail: state.lockedOut ? `Locked out after ${user.badPwdCount} bad passwords` : "Not locked",
    },
    {
      name: "Account not expired",
      passed: !state.accountExpired,
      detail: user.accountExpires ? `Expires ${user.accountExpires.slice(0, 10)}` : "Never expires",
    },
    {
      name: "Password not expired",
      passed: !state.passwordExpiredByAge,
      detail: state.passwordExpiresAt
        ? `Password expires ${new Date(state.passwordExpiresAt).toISOString().slice(0, 10)}`
        : user.passwordNeverExpires
          ? "Password never expires"
          : "No expiry while a change is pending",
    },
    {
      name: "No password change required",
      passed: !state.mustChangePassword,
      detail: state.mustChangePassword ? "User must change password at next logon" : "Not required",
    },
  ];
  const failures: [boolean, string, string][] = [
    [noLogonServer, "0xC000005E", "There are currently no logon servers available to service the logon request."],
    [!user.enabled, "0xC0000072", "The account is disabled."],
    [state.lockedOut, "0xC0000234", "The account is locked out."],
    [state.accountExpired, "0xC0000193", "The account has expired."],
    [state.passwordExpiredByAge, "0xC0000071", "The password has expired."],
    [state.mustChangePassword, "0xC0000224", "The user must change their password before signing in."],
  ];
  const failure = failures.find(([hit]) => hit);
  return {
    userId,
    sam: user.sam,
    result: failure ? "Failure" : "Success",
    status: failure ? failure[1] : "0x0",
    reason: failure ? failure[2] : "The account can sign in.",
    checks,
  };
}

const LEVEL_ORDER: AccessLevel[] = ["None", "Read", "Modify", "FullControl"];

export function levelRank(level: AccessLevel): number {
  return LEVEL_ORDER.indexOf(level);
}

export function rightToLevel(right: ShareRight | NtfsRight): AccessLevel {
  switch (right) {
    case "FullControl":
      return "FullControl";
    case "Modify":
    case "Change":
      return "Modify";
    default:
      return "Read";
  }
}

export interface TokenEntry {
  key: string;
  name: string;
  /** Display names from the user to this principal, e.g. [user, Finance-Staff, Finance-Share-RW]. */
  via: string[];
}

/** The simulated access token: user SID, transitive groups and well-known SIDs. */
export function accessToken(world: World, userId: string): Map<string, TokenEntry> {
  const token = new Map<string, TokenEntry>();
  const user = world.users[userId];
  if (!user) return token;
  token.set(`object:${user.id}`, { key: `object:${user.id}`, name: user.sam, via: [user.sam] });
  for (const gp of transitiveGroups(world, userId)) {
    const via = [user.sam, ...gp.path.map((id) => world.groups[id]?.sam ?? id)];
    token.set(`object:${gp.group.id}`, { key: `object:${gp.group.id}`, name: gp.group.sam, via });
  }
  for (const wk of [WELL_KNOWN_SIDS.everyone, WELL_KNOWN_SIDS.authenticatedUsers]) {
    token.set(`sid:${wk.sid}`, { key: `sid:${wk.sid}`, name: wk.name, via: [user.sam, wk.name] });
  }
  return token;
}

export function principalKey(ace: AceEntry): string {
  return ace.principal.kind === "object" ? `object:${ace.principal.id}` : `sid:${ace.principal.sid}`;
}

export function principalName(world: World, ace: AceEntry): string {
  if (ace.principal.kind === "wellknown") return ace.principal.name;
  const obj = getObject(world, ace.principal.id);
  if (!obj) return `Unknown (${ace.principal.id.slice(0, 8)})`;
  if (obj.kind === "group" && obj.rid === 544) return "BUILTIN\\Administrators";
  return `${world.domain.netbios}\\${obj.sam}`;
}

export interface AceMatch {
  layer: "Share" | "NTFS";
  principal: string;
  rights: string;
  type: "Allow" | "Deny";
  via: string[];
}

export interface ShareAccessEvaluation {
  userId: string;
  shareId: string;
  unc: string;
  level: AccessLevel;
  shareLevel: AccessLevel;
  ntfsLevel: AccessLevel;
  authenticated: boolean;
  authReason: string;
  /** Whether the file server answers SMB (TCP 445) from the user's device. */
  reachable: boolean;
  networkDetail: string;
  matches: AceMatch[];
  summary: string;
}

function evaluateLayer(world: World, acl: AceEntry[], token: Map<string, TokenEntry>, layer: "Share" | "NTFS") {
  let allow: AccessLevel = "None";
  let deny: AccessLevel = "None";
  const matches: AceMatch[] = [];
  for (const ace of acl) {
    const entry = token.get(principalKey(ace));
    if (!entry) continue;
    const level = rightToLevel(ace.rights);
    matches.push({ layer, principal: principalName(world, ace), rights: ace.rights, type: ace.type, via: entry.via });
    if (ace.type === "Allow" && levelRank(level) > levelRank(allow)) allow = level;
    if (ace.type === "Deny" && levelRank(level) > levelRank(deny)) deny = level;
  }
  // Simplified Windows semantics: any matching Deny removes the denied right
  // and everything above it, so Deny Read means no access at all.
  let effective = allow;
  if (deny !== "None") {
    const capped = levelRank(deny) - 1;
    effective = LEVEL_ORDER[Math.max(0, Math.min(levelRank(allow), capped))];
  }
  return { level: effective, matches };
}

export function shareUnc(world: World, share: FileShare): string {
  const server = world.computers[share.serverId];
  return `\\\\${server?.cn ?? "UNKNOWN"}\\${share.name}`;
}

/** Effective access through SMB: the more restrictive of share and NTFS permissions. */
export function evaluateShareAccess(world: World, userId: string, shareId: string, nowMs: number): ShareAccessEvaluation {
  const share = world.shares[shareId];
  const user = world.users[userId];
  const unc = share ? shareUnc(world, share) : shareId;
  if (!share || !user) {
    return {
      userId,
      shareId,
      unc,
      level: "None",
      shareLevel: "None",
      ntfsLevel: "None",
      authenticated: false,
      authReason: !user ? "User not found." : "Share not found.",
      reachable: false,
      networkDetail: "",
      matches: [],
      summary: !user ? "User not found." : "Share not found.",
    };
  }
  const signIn = evaluateSignIn(world, userId, nowMs);
  const token = accessToken(world, userId);
  const shareLayer = evaluateLayer(world, share.shareAcl, token, "Share");
  const ntfsLayer = evaluateLayer(world, share.ntfsAcl, token, "NTFS");
  const combined = LEVEL_ORDER[Math.min(levelRank(shareLayer.level), levelRank(ntfsLayer.level))];
  const authenticated = signIn.result === "Success";
  const server = world.computers[share.serverId];
  const source = userEndpoint(world, userId);
  const path = server ? testConnection(world, source, server.cn, 445) : null;
  const reachable = Boolean(path?.tcpSucceeded);
  const networkDetail = !server ? "The file server no longer exists." : reachable ? `SMB on ${server.cn} answers from ${source.label}.` : `${server.cn} can't be reached on SMB (TCP 445) from ${source.label}: ${STAGE_TEXT[path?.stage ?? "offline"].toLowerCase()}.`;
  const level = authenticated && reachable ? combined : "None";
  let summary: string;
  if (!authenticated) summary = `Access denied: the account cannot authenticate (${signIn.reason.replace(/\.$/, "")}).`;
  else if (!reachable) summary = `The network path was not found: ${networkDetail}`;
  else if (level === "None") {
    summary =
      ntfsLayer.level === "None" && shareLayer.level === "None"
        ? "Access denied: no share or NTFS permission matches the user's token."
        : ntfsLayer.level === "None"
          ? "Access denied: no NTFS permission on the folder matches the user's token."
          : "Access denied: no share permission matches the user's token.";
  } else summary = `Effective access: ${level} (share ${shareLayer.level}, NTFS ${ntfsLayer.level}).`;
  return {
    userId,
    shareId,
    unc,
    level,
    shareLevel: shareLayer.level,
    ntfsLevel: ntfsLayer.level,
    authenticated,
    authReason: signIn.reason,
    reachable,
    networkDetail,
    matches: [...shareLayer.matches, ...ntfsLayer.matches],
    summary,
  };
}

export function findShareByPath(world: World, path: string): FileShare | undefined {
  const m = /^\\\\([^\\]+)\\([^\\]+)\\?$/.exec(path.trim());
  if (!m) return undefined;
  const server = m[1].toLowerCase().split(".")[0];
  return Object.values(world.shares).find(
    (s) => world.computers[s.serverId]?.cn.toLowerCase() === server && s.name.toLowerCase() === m[2].toLowerCase(),
  );
}

export function domainUsersGroupId(world: World): string | undefined {
  return groupByRid(world, RID.domainUsers)?.id;
}
