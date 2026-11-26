// Starter Python scripts for C:\Lab (the lab's Python subset). They use the
// simulated Microsoft Graph through the northstar module, page through
// results the way real Graph code must, and write CSV/JSON into C:\Lab.

export const STALE_USERS_PY = String.raw`"""
Get-StaleUsers.py - enabled accounts that haven't signed in for N days.

Pages through /v1.0/users the way real Graph code must (100 users per page,
then follow @odata.nextLink), reads signInActivity (needs AuditLog.Read.All
and a role that can read sign-in logs), and writes a CSV to C:\Lab.

    python .\Get-StaleUsers.py
    python .\Get-StaleUsers.py --days 30
"""
import csv
import sys
from datetime import datetime, timedelta, timezone

import northstar

days = 90
if "--days" in sys.argv:
    days = int(sys.argv[sys.argv.index("--days") + 1])

graph = northstar.connect_graph(["User.Read.All", "AuditLog.Read.All"])
cutoff = northstar.now() - timedelta(days=days)

url = "/v1.0/users?$select=displayName,userPrincipalName,department,accountEnabled,signInActivity"
users = []
pages = 0
while url:
    response = graph.get(url)
    response.raise_for_status()
    page = response.json()
    users.extend(page["value"])
    pages += 1
    url = page.get("@odata.nextLink")

stale = []
for user in users:
    if not user["accountEnabled"]:
        continue
    last = (user.get("signInActivity") or {}).get("lastSignInDateTime")
    when = datetime.fromisoformat(last).replace(tzinfo=None) if last else None
    if when is None or when < cutoff:
        stale.append({
            "displayName": user["displayName"],
            "userPrincipalName": user["userPrincipalName"],
            "department": user.get("department") or "",
            "lastSignIn": when.strftime("%Y-%m-%d") if when else "Never",
        })

stale.sort(key=lambda u: u["lastSignIn"])
name = f"StaleUsers-{northstar.now():%Y%m%d}.csv"
with open(name, "w", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=["displayName", "userPrincipalName", "department", "lastSignIn"])
    writer.writeheader()
    writer.writerows(stale)

print(f"Read {len(users)} users in {pages} pages.")
print(f"{len(stale)} enabled accounts with no sign-in for {days} days. Saved C:\\Lab\\{name}")
for u in stale[:10]:
    print(f"  {u['displayName']:<24} {u['department']:<16} {u['lastSignIn']}")
`;

export const DEVICE_COMPLIANCE_PY = String.raw`"""
Device-Compliance.py - non-compliant Intune devices, grouped by reason.

Uses /v1.0/deviceManagement/managedDevices with a $filter, then counts by
model and user department. Needs an Intune role that can read devices
(the IT Support Analyst is a Help Desk Operator).

    python .\Device-Compliance.py
"""
import json
from collections import Counter

import northstar

graph = northstar.connect_graph(["DeviceManagementManagedDevices.Read.All", "User.Read.All"])

response = graph.get(
    "/v1.0/deviceManagement/managedDevices",
    params={"$filter": "complianceState eq 'noncompliant'", "$select": "deviceName,userPrincipalName,model,osVersion,lastSyncDateTime"},
)
if not response.ok:
    error = response.json()["error"]
    print(f"Graph refused the request: {response.status_code} {error['code']}: {error['message']}")
    raise SystemExit(1)

devices = response.json()["value"]
print(f"{len(devices)} non-compliant devices")
for d in devices:
    print(f"  {d['deviceName']:<12} {d['userPrincipalName']:<34} last sync {d['lastSyncDateTime'][:16]}")

by_model = Counter(d["model"] for d in devices)
summary = {"generated": str(northstar.now()), "nonCompliant": len(devices), "byModel": dict(by_model), "devices": devices}
with open("DeviceCompliance.json", "w") as f:
    json.dump(summary, f, indent=2)
print("Saved C:\\Lab\\DeviceCompliance.json")
`;

export const LICENCE_CHECK_PY = String.raw`"""
Check-Licences.py - warn when a licence is close to running out.

Reads /v1.0/subscribedSkus and exits with code 1 when any product has fewer
free seats than the threshold, so a scheduled task shows the failure.

    python .\Check-Licences.py
    python .\Check-Licences.py --min-free 10
"""
import sys

import northstar

min_free = 5
if "--min-free" in sys.argv:
    min_free = int(sys.argv[sys.argv.index("--min-free") + 1])

graph = northstar.connect_graph(["Organization.Read.All"])
skus = graph.get("/v1.0/subscribedSkus").json()["value"]

low = []
for sku in skus:
    total = sku["prepaidUnits"]["enabled"]
    used = sku["consumedUnits"]
    free = total - used
    print(f"{sku['skuPartNumber']:<18} {used:>4} of {total:<4} used, {free} free")
    if free < min_free:
        low.append(sku["skuPartNumber"])

if low:
    print(f"WARNING: fewer than {min_free} seats left for {', '.join(low)}")
    sys.exit(1)
print("All licences have headroom.")
`;
