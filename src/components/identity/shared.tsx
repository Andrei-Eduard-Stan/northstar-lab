import { useId, useState, type FormEvent, type ReactNode } from "react";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CLIENT_APP_LABEL, DEVICE_LABEL, OUTCOME_LABEL, SIGN_IN_LOCATIONS, type CloudSignInEvaluation, type DeviceState, type SignInRequest } from "@/lab/entra";
import type { ClientAppType, CloudUser, World } from "@/lab/types";
import { errorText } from "@/lib/lab-actions";
import { APP_CHOICES, ENTRA, OUTCOME_TONE, signInTone } from "@/lib/identity-ui";
import { useUiStore } from "@/lib/store";
import { engine } from "@/state/lab";

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(9rem,auto)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value === null || value === undefined || value === "" ? <span className="text-muted-foreground">Not set</span> : value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={id} className="mr-auto text-sm font-semibold">
          {title}
        </h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function SourceBadge({ user }: { user: Pick<CloudUser, "source" | "userType"> }) {
  if (user.userType === "Guest") return <StatusBadge tone="neutral">Guest</StatusBadge>;
  return user.source === "synced" ? <StatusBadge tone="info">Synced from AD</StatusBadge> : <StatusBadge tone="neutral">Cloud only</StatusBadge>;
}

function ChoiceSelect<T extends string>({ id, label, value, onChange, options }: { id: string; label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={(v) => onChange(v as T)}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The sign-in tool: Conditional Access What If (not logged) or a simulated sign-in (recorded in the sign-in log). */
export function SignInTool({ world, initialUpn = "", title = "Test a sign-in" }: { world: World; initialUpn?: string; title?: string }) {
  const id = useId();
  const [upn, setUpn] = useState(initialUpn);
  const [app, setApp] = useState("exchange");
  const [location, setLocation] = useState("london");
  const [clientApp, setClientApp] = useState<ClientAppType>("modern");
  const [device, setDevice] = useState<DeviceState>("hybrid");
  const [result, setResult] = useState<{ mode: "whatif" | "signin"; e: CloudSignInEvaluation } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const upns = Object.values(world.entra.users)
    .filter((u) => !u.deletedAt)
    .map((u) => u.userPrincipalName)
    .sort();
  const run = (mode: "whatif" | "signin") => (event?: FormEvent) => {
    event?.preventDefault();
    const req: SignInRequest = { upn: upn.trim(), app, location, clientApp, device };
    if (!req.upn) {
      setError("Enter the user's sign-in name (UPN).");
      return;
    }
    try {
      const e = mode === "whatif" ? engine.entra.whatIf(req, ENTRA) : engine.entra.testSignIn(req, ENTRA);
      setResult({ mode, e });
      setError(null);
      useUiStore.getState().announce(`${mode === "whatif" ? "What If" : "Sign-in test"}: ${e.access ? "access granted" : e.reason}`);
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 rounded-md border p-3">
      <h3 id={`${id}-title`} className="text-sm font-semibold">
        {title}
      </h3>
      <form onSubmit={run("whatif")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="grid gap-1.5 sm:col-span-2 lg:col-span-1">
          <Label htmlFor={`${id}-upn`}>User (sign-in name)</Label>
          <Input id={`${id}-upn`} list={`${id}-upns`} value={upn} onChange={(e) => setUpn(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
          <datalist id={`${id}-upns`}>
            {upns.map((u) => (
              <option key={u} value={u} />
            ))}
          </datalist>
        </div>
        <ChoiceSelect id={`${id}-app`} label="Application" value={app} onChange={setApp} options={APP_CHOICES.map((a) => ({ value: a.key, label: a.label }))} />
        <ChoiceSelect id={`${id}-loc`} label="Location" value={location} onChange={setLocation} options={SIGN_IN_LOCATIONS.map((l) => ({ value: l.id, label: `${l.name} (${l.ip})` }))} />
        <ChoiceSelect id={`${id}-client`} label="Client app" value={clientApp} onChange={setClientApp} options={(Object.keys(CLIENT_APP_LABEL) as ClientAppType[]).map((c) => ({ value: c, label: CLIENT_APP_LABEL[c] }))} />
        <ChoiceSelect id={`${id}-device`} label="Device" value={device} onChange={setDevice} options={(Object.keys(DEVICE_LABEL) as DeviceState[]).map((d) => ({ value: d, label: DEVICE_LABEL[d] }))} />
        <div className="flex flex-wrap items-end gap-2">
          <Button type="submit" variant="outline">
            What If
          </Button>
          <Button type="button" onClick={run("signin")}>
            Simulate sign-in
          </Button>
        </div>
      </form>
      {error && (
        <p id={`${id}-error`} className="text-sm text-red-800 dark:text-red-300">
          {error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">What If evaluates the policies without signing in. Simulate sign-in is recorded in the sign-in log. Both are recorded in the audit log. Simulated: no real MFA prompt or token is issued.</p>
      {result && <SignInResultView e={result.e} mode={result.mode} />}
    </section>
  );
}

export function SignInResultView({ e, mode }: { e: CloudSignInEvaluation; mode: "whatif" | "signin" }) {
  return (
    <div className="space-y-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={e.access ? "success" : signInTone(e.signIn)}>{e.access ? "Access granted" : e.signIn === "Success" ? "Signed in, no access" : e.signIn}</StatusBadge>
        {e.errorCode !== null && <span className="ns-mono text-xs">AADSTS{e.errorCode}</span>}
        <span className="text-xs text-muted-foreground">{mode === "whatif" ? "What If result" : "Recorded in the sign-in log"}</span>
      </div>
      <p className="text-sm break-words">{e.reason}</p>
      <ol className="space-y-1 text-sm">
        {e.steps.map((s) => (
          <li key={s.label} className="flex items-start gap-2">
            <StatusBadge tone={s.passed ? "success" : "danger"}>{s.passed ? "Pass" : "Fail"}</StatusBadge>
            <span className="min-w-0">
              <span className="font-medium">{s.label}</span>: {s.detail}
            </span>
          </li>
        ))}
      </ol>
      {e.policies.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-xs font-semibold">Conditional Access policies</h4>
          <ul className="divide-y rounded-md border text-sm">
            {e.policies.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start gap-2 px-3 py-1.5">
                <StatusBadge tone={OUTCOME_TONE[p.outcome]}>{OUTCOME_LABEL[p.outcome]}</StatusBadge>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs break-words">{p.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
