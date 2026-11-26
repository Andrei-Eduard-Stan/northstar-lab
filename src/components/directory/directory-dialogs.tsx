import { useId, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { CheckIcon, ChevronsUpDownIcon, TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { containerDnOf } from "@/lab/directory";
import { passwordProblem, type NewGroupInput, type NewUserInput, type UserChanges } from "@/lab/engine";
import { DEPARTMENTS, OFFICES } from "@/lab/names";
import type { DirectoryObject, GroupCategory, GroupScope, UserObject, World } from "@/lab/types";
import { containerOptions, psContainerDn, psDn, suggestMail, suggestSam } from "@/lib/directory-ui";
import { formAction } from "@/lib/lab-actions";
import { psQuote } from "@/lib/lab-format";
import { objectName } from "@/lib/object-status";
import { cn } from "@/lib/utils";
import { engine } from "@/state/lab";

const UI = { source: "Directory UI" } as const;
const DEPARTMENT_NAMES = ["Executive", ...DEPARTMENTS.map((d) => d.name)].sort();
const NONE = "__none";

// ------------------------------------------------------------------ fields

function describedBy(id: string, hint?: ReactNode, error?: string | null) {
  return [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
}

function Field({ id, label, required, hint, error, children, className }: { id: string; label: string; required?: boolean; hint?: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <Label htmlFor={id}>
        {label}
        {required && (
          <span aria-hidden="true" className="text-red-700 dark:text-red-400">
            *
          </span>
        )}
      </Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

function TextField({ id, label, value, onChange, required, hint, error, type = "text", autoComplete, mono }: { id: string; label: string; value: string; onChange: (v: string) => void; required?: boolean; hint?: ReactNode; error?: string | null; type?: string; autoComplete?: string; mono?: boolean }) {
  return (
    <Field id={id} label={label} required={required} hint={hint} error={error}>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, hint, error)}
        autoComplete={autoComplete ?? "off"}
        className={cn(mono && "ns-mono")}
      />
    </Field>
  );
}

function CheckField({ id, label, checked, onChange, hint }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} aria-describedby={hint ? `${id}-hint` : undefined} className="mt-0.5" />
      <div className="grid gap-0.5">
        <Label htmlFor={id} className="font-normal">
          {label}
        </Label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Alert variant="destructive" role="alert">
      <TriangleAlertIcon aria-hidden="true" />
      <AlertDescription className="whitespace-normal">{message}</AlertDescription>
    </Alert>
  );
}

function ContainerSelect({ id, world, value, onChange, error }: { id: string; world: World; value: string; onChange: (v: string) => void; error?: string | null }) {
  const options = useMemo(() => containerOptions(world).filter((o) => o.kind !== "domain" && o.id !== "cn-builtin"), [world]);
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full" aria-invalid={error ? true : undefined}>
        <SelectValue placeholder="Choose a container" />
      </SelectTrigger>
      <SelectContent position="popper" className="max-h-72">
        {options.map((o) => (
          <SelectItem key={o.id} value={o.id}>
            {o.path}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function PersonCombobox({ id, world, value, onChange, excludeId, emptyLabel = "No manager", allowNone = true }: { id: string; world: World; value: string | null; onChange: (id: string | null) => void; excludeId?: string; emptyLabel?: string; allowNone?: boolean }) {
  const [open, setOpen] = useState(false);
  const people = useMemo(
    () =>
      Object.values(world.users)
        .filter((u) => u.accountType === "person" && u.id !== excludeId)
        .sort((a, b) => objectName(a).localeCompare(objectName(b))),
    [world, excludeId],
  );
  const selected = value ? world.users[value] : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="h-9 w-full justify-between font-normal">
          <span className={cn("min-w-0 text-left whitespace-normal", !selected && "text-muted-foreground")}>{selected ? `${objectName(selected)} (${selected.sam})` : emptyLabel}</span>
          <ChevronsUpDownIcon aria-hidden="true" className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(24rem,90vw)] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search by name or account" />
          <CommandList>
            <CommandEmpty>No one matches.</CommandEmpty>
            <CommandGroup>
              {allowNone && (
                <CommandItem
                  value="__no-manager"
                  onSelect={() => {
                    onChange(null);
                    setOpen(false);
                  }}
                >
                  <CheckIcon aria-hidden="true" className={cn(value ? "opacity-0" : "opacity-100")} />
                  {emptyLabel}
                </CommandItem>
              )}
              {people.map((u) => (
                <CommandItem
                  key={u.id}
                  value={`${objectName(u)} ${u.sam} ${u.title ?? ""}`}
                  onSelect={() => {
                    onChange(u.id);
                    setOpen(false);
                  }}
                >
                  <CheckIcon aria-hidden="true" className={cn(value === u.id ? "opacity-100" : "opacity-0")} />
                  <span className="min-w-0 whitespace-normal">
                    {objectName(u)} <span className="ns-mono text-xs">{u.sam}</span>
                    {u.title && <span className="block text-xs text-muted-foreground">{u.title}</span>}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function policyHint(world: World): string {
  const p = world.policy;
  return `At least ${p.minLength} characters${p.complexity ? ", using three of: upper case, lower case, digits, symbols. It can't contain the account name or parts of the full name" : ""}.`;
}

// ------------------------------------------------------------- user forms

export function NewUserDialog({ open, onOpenChange, world, defaultContainerId, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; defaultContainerId: string; onCreated: (id: string) => void }) {
  const id = useId();
  const startContainer = world.containers[defaultContainerId]?.kind === "ou" && defaultContainerId !== "ou-groups" ? defaultContainerId : "ou-staff";
  const [given, setGiven] = useState("");
  const [surname, setSurname] = useState("");
  const [display, setDisplay] = useState<string | null>(null);
  const [sam, setSam] = useState<string | null>(null);
  const [mail, setMail] = useState<string | null>(null);
  const [containerId, setContainerId] = useState(startContainer);
  const [department, setDepartment] = useState(NONE);
  const [title, setTitle] = useState("");
  const [office, setOffice] = useState("London");
  const [managerId, setManagerId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mustChange, setMustChange] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const domain = world.domain.dnsRoot;
  const fullName = [given.trim(), surname.trim()].filter(Boolean).join(" ");
  const displayValue = display ?? fullName;
  const samValue = sam ?? suggestSam(world, given, surname);
  const mailValue = mail ?? suggestMail(given, surname, domain);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (!given.trim()) next.given = "Enter a first name.";
    if (!surname.trim()) next.surname = "Enter a last name.";
    if (!samValue) next.sam = "Enter an account name.";
    else if (!/^[A-Za-z0-9._-]{1,20}$/.test(samValue)) next.sam = "Use up to 20 letters, digits, dots, dashes or underscores.";
    else if (Object.values(world.users).some((u) => u.sam.toLowerCase() === samValue.toLowerCase())) next.sam = `${samValue} is already in use.`;
    if (enabled && !password) next["password"] = "An enabled account needs a password.";
    if (password) {
      const problem = passwordProblem(world, password, { sam: samValue, cn: displayValue || fullName, displayName: displayValue });
      if (problem) next["password"] = problem;
      else if (password !== confirm) next.confirm = "The passwords don't match.";
    }
    setErrors(next);
    if (Object.keys(next).length) {
      setFailure(null);
      return;
    }
    const input: NewUserInput = {
      name: displayValue || fullName,
      givenName: given.trim(),
      surname: surname.trim(),
      displayName: displayValue || fullName,
      sam: samValue,
      upn: `${samValue}@${domain}`,
      mail: mailValue || undefined,
      parentId: containerId,
      department: department === NONE ? undefined : department,
      title: title.trim() || undefined,
      office,
      city: office,
      company: "Northstar Labs",
      managerId,
      password: password || undefined,
      changePasswordAtLogon: mustChange,
      enabled,
    };
    const parts = [
      `New-ADUser -Name ${psQuote(input.name)} -GivenName ${psQuote(input.givenName ?? "")} -Surname ${psQuote(input.surname ?? "")}`,
      `-SamAccountName ${samValue} -UserPrincipalName ${input.upn} -Path ${psContainerDn(world, containerId)}`,
      input.department ? `-Department ${psQuote(input.department)}` : "",
      input.title ? `-Title ${psQuote(input.title)}` : "",
      password ? "-AccountPassword (Read-Host -AsSecureString)" : "",
      mustChange && password ? "-ChangePasswordAtLogon $true" : "",
      `-Enabled $${enabled}`,
    ];
    let createdId: string | null = null;
    const error = formAction(
      () => {
        const created = engine.createUser(input, UI);
        if ("id" in created) createdId = created.id;
      },
      { message: `Created ${samValue}${enabled ? "" : " (disabled)"} in ${world.containers[containerId]?.name ?? "the directory"}.`, command: parts.filter(Boolean).join(" ") },
    );
    setFailure(error);
    if (!error && createdId) {
      onOpenChange(false);
      onCreated(createdId);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New user</DialogTitle>
          <DialogDescription>Creates the account in {world.containers[containerId]?.name ?? "the selected container"} as the acting persona.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id={`${id}-given`} label="First name" required value={given} onChange={setGiven} error={errors.given} autoComplete="off" />
            <TextField id={`${id}-surname`} label="Last name" required value={surname} onChange={setSurname} error={errors.surname} />
            <TextField id={`${id}-display`} label="Display name" value={displayValue} onChange={setDisplay} />
            <TextField
              id={`${id}-sam`}
              label="Account name"
              required
              mono
              value={samValue}
              onChange={setSam}
              error={errors.sam}
              hint={samValue ? `Signs in as ${samValue}@${domain}` : undefined}
            />
            <TextField id={`${id}-mail`} label="Email" type="email" value={mailValue} onChange={setMail} />
            <Field id={`${id}-container`} label="Container" required>
              <ContainerSelect id={`${id}-container`} world={world} value={containerId} onChange={setContainerId} />
            </Field>
            <Field id={`${id}-department`} label="Department">
              <Select value={department} onValueChange={setDepartment}>
                <SelectTrigger id={`${id}-department`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-72">
                  <SelectItem value={NONE}>Not set</SelectItem>
                  {DEPARTMENT_NAMES.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField id={`${id}-title`} label="Job title" value={title} onChange={setTitle} />
            <Field id={`${id}-office`} label="Office">
              <Select value={office} onValueChange={setOffice}>
                <SelectTrigger id={`${id}-office`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OFFICES.map((o) => (
                    <SelectItem key={o.name} value={o.name}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field id={`${id}-manager`} label="Manager">
              <PersonCombobox id={`${id}-manager`} world={world} value={managerId} onChange={setManagerId} />
            </Field>
            <TextField
              id={`${id}-password`}
              label="Password"
              type="password"
              required={enabled}
              autoComplete="new-password"
              value={password}
              onChange={setPassword}
              error={errors.password}
              hint={policyHint(world)}
            />
            <TextField id={`${id}-confirm`} label="Confirm password" type="password" autoComplete="new-password" value={confirm} onChange={setConfirm} error={errors.confirm} />
          </div>
          <div className="grid gap-2">
            <CheckField id={`${id}-must`} label="User must change password at next logon" checked={mustChange} onChange={setMustChange} />
            <CheckField id={`${id}-enabled`} label="Account is enabled" checked={enabled} onChange={setEnabled} hint="A disabled account can be created without a password." />
          </div>
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Create user</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditUserDialog({ open, onOpenChange, world, user }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; user: UserObject }) {
  const id = useId();
  const [form, setForm] = useState(() => ({
    givenName: user.givenName ?? "",
    surname: user.surname ?? "",
    displayName: user.displayName ?? "",
    mail: user.mail ?? "",
    department: user.department ?? NONE,
    title: user.title ?? "",
    office: user.office ?? NONE,
    phone: user.phone ?? "",
    employeeId: user.employeeId ?? "",
    description: user.description ?? "",
    managerId: user.managerId ?? null,
    passwordNeverExpires: user.passwordNeverExpires,
    cannotChangePassword: user.cannotChangePassword,
  }));
  const [failure, setFailure] = useState<string | null>(null);
  const set = <K extends keyof typeof form>(key: K) => (value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const departments = DEPARTMENT_NAMES.includes(form.department) || form.department === NONE ? DEPARTMENT_NAMES : [form.department, ...DEPARTMENT_NAMES];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const changes: UserChanges = {};
    const params: string[] = [];
    const text = (key: "givenName" | "surname" | "displayName" | "mail" | "title" | "phone" | "employeeId" | "description", param: string) => {
      const next = form[key].trim();
      if (next !== (user[key] ?? "")) {
        changes[key] = next || null;
        params.push(next ? `-${param} ${psQuote(next)}` : `-Clear ${param}`);
      }
    };
    text("givenName", "GivenName");
    text("surname", "Surname");
    text("displayName", "DisplayName");
    text("mail", "EmailAddress");
    text("title", "Title");
    text("phone", "OfficePhone");
    text("employeeId", "EmployeeID");
    text("description", "Description");
    const department = form.department === NONE ? "" : form.department;
    if (department !== (user.department ?? "")) {
      changes.department = department || null;
      params.push(department ? `-Department ${psQuote(department)}` : "-Clear Department");
    }
    const office = form.office === NONE ? "" : form.office;
    if (office !== (user.office ?? "")) {
      changes.office = office || null;
      params.push(office ? `-Office ${psQuote(office)}` : "-Clear Office");
    }
    if ((form.managerId ?? null) !== (user.managerId ?? null)) {
      changes.managerId = form.managerId;
      params.push(form.managerId ? `-Manager ${world.users[form.managerId]?.sam ?? form.managerId}` : "-Manager $null");
    }
    if (form.passwordNeverExpires !== user.passwordNeverExpires) {
      changes.passwordNeverExpires = form.passwordNeverExpires;
      params.push(`-PasswordNeverExpires $${form.passwordNeverExpires}`);
    }
    if (form.cannotChangePassword !== user.cannotChangePassword) {
      changes.cannotChangePassword = form.cannotChangePassword;
      params.push(`-CannotChangePassword $${form.cannotChangePassword}`);
    }
    if (params.length === 0) {
      onOpenChange(false);
      return;
    }
    const error = formAction(() => engine.updateUser(user.id, changes, UI), {
      message: `Updated ${user.sam} (${params.length} ${params.length === 1 ? "change" : "changes"}).`,
      command: `Set-ADUser -Identity ${user.sam} ${params.join(" ")}`,
    });
    setFailure(error);
    if (!error) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit {objectName(user)}</DialogTitle>
          <DialogDescription className="ns-mono break-all">{user.sam}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id={`${id}-given`} label="First name" value={form.givenName} onChange={set("givenName")} />
            <TextField id={`${id}-surname`} label="Last name" value={form.surname} onChange={set("surname")} />
            <TextField id={`${id}-display`} label="Display name" value={form.displayName} onChange={set("displayName")} />
            <TextField id={`${id}-mail`} label="Email" type="email" value={form.mail} onChange={set("mail")} />
            <Field id={`${id}-department`} label="Department">
              <Select value={form.department} onValueChange={set("department")}>
                <SelectTrigger id={`${id}-department`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="max-h-72">
                  <SelectItem value={NONE}>Not set</SelectItem>
                  {departments.map((d) => (
                    <SelectItem key={d} value={d}>
                      {d}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField id={`${id}-title`} label="Job title" value={form.title} onChange={set("title")} />
            <Field id={`${id}-office`} label="Office">
              <Select value={form.office} onValueChange={set("office")}>
                <SelectTrigger id={`${id}-office`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Not set</SelectItem>
                  {OFFICES.map((o) => (
                    <SelectItem key={o.name} value={o.name}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <TextField id={`${id}-phone`} label="Office phone" value={form.phone} onChange={set("phone")} />
            <TextField id={`${id}-employee`} label="Employee ID" value={form.employeeId} onChange={set("employeeId")} />
            <Field id={`${id}-manager`} label="Manager">
              <PersonCombobox id={`${id}-manager`} world={world} value={form.managerId} onChange={set("managerId")} excludeId={user.id} />
            </Field>
            <Field id={`${id}-description`} label="Description" className="sm:col-span-2">
              <Textarea id={`${id}-description`} value={form.description} onChange={(e) => set("description")(e.target.value)} rows={2} />
            </Field>
          </div>
          <div className="grid gap-2">
            <CheckField id={`${id}-never`} label="Password never expires" checked={form.passwordNeverExpires} onChange={set("passwordNeverExpires")} />
            <CheckField id={`${id}-cannot`} label="User cannot change password" checked={form.cannotChangePassword} onChange={set("cannotChangePassword")} />
          </div>
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Save changes</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({ open, onOpenChange, world, user, lockedOut }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; user: UserObject; lockedOut: boolean }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [mustChange, setMustChange] = useState(true);
  const [unlock, setUnlock] = useState(lockedOut);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Record<string, string> = {};
    if (!password) next["password"] = "Enter the new password.";
    else {
      const problem = passwordProblem(world, password, user);
      if (problem) next["password"] = problem;
      else if (password !== confirm) next.confirm = "The passwords don't match.";
    }
    setErrors(next);
    if (Object.keys(next).length) {
      setFailure(null);
      return;
    }
    const command = [
      `Set-ADAccountPassword -Identity ${user.sam} -Reset -NewPassword (Read-Host -AsSecureString)`,
      mustChange ? `Set-ADUser -Identity ${user.sam} -ChangePasswordAtLogon $true` : "",
      unlock ? `Unlock-ADAccount -Identity ${user.sam}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    const error = formAction(() => engine.resetPassword(user.id, password, { mustChange, unlock }, UI), {
      message: `Password reset for ${user.sam}${unlock ? " and account unlocked" : ""}.`,
      command,
    });
    setFailure(error);
    if (!error) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset password for {objectName(user)}</DialogTitle>
          <DialogDescription className="ns-mono break-all">{user.sam}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          <TextField id={`${id}-password`} label="New password" type="password" required autoComplete="new-password" value={password} onChange={setPassword} error={errors.password} hint={policyHint(world)} />
          <TextField id={`${id}-confirm`} label="Confirm password" type="password" required autoComplete="new-password" value={confirm} onChange={setConfirm} error={errors.confirm} />
          <CheckField id={`${id}-must`} label="User must change password at next logon" checked={mustChange} onChange={setMustChange} />
          <CheckField id={`${id}-unlock`} label="Unlock the account" checked={unlock} onChange={setUnlock} hint={lockedOut ? "The account is locked out." : "The account isn't locked out."} />
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Reset password</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------- pick and move

export function PickObjectsDialog({
  open,
  onOpenChange,
  title,
  description,
  candidates,
  multiple,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  candidates: DirectoryObject[];
  multiple: boolean;
  confirmLabel: string;
  onConfirm: (ids: string[]) => string | null;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const q = query.trim().toLowerCase();
  const matches = candidates.filter((o) => !q || objectName(o).toLowerCase().includes(q) || o.sam.toLowerCase().includes(q) || (o.kind === "group" && (o.description ?? "").toLowerCase().includes(q)));
  const shown = matches.slice(0, 60);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (chosen.length === 0) return;
    const error = onConfirm(chosen);
    setFailure(error);
    if (!error) onOpenChange(false);
  };

  const row = (o: DirectoryObject) => (
    <span className="grid min-w-0">
      <span className="font-medium break-words">{objectName(o)}</span>
      <span className="text-xs break-words text-muted-foreground">
        <span className="ns-mono">{o.sam}</span>
        {o.kind === "group" && o.description ? ` · ${o.description}` : ""}
        {o.kind === "user" && o.department ? ` · ${o.department}` : ""}
      </span>
    </span>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-search`}>Search</Label>
            <Input id={`${id}-search`} type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">
              {matches.length > shown.length ? `Showing ${shown.length} of ${matches.length} matches` : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`}
            </legend>
            <div className="max-h-72 overflow-y-auto rounded-md border">
              {shown.length === 0 && <p className="p-3 text-sm text-muted-foreground">Nothing matches that search.</p>}
              {multiple ? (
                <ul className="divide-y">
                  {shown.map((o) => (
                    <li key={o.id} className="flex items-start gap-2 px-3 py-2">
                      <Checkbox
                        id={`${id}-${o.id}`}
                        checked={chosen.includes(o.id)}
                        onCheckedChange={(v) => setChosen((c) => (v === true ? [...c, o.id] : c.filter((x) => x !== o.id)))}
                        className="mt-0.5"
                      />
                      <Label htmlFor={`${id}-${o.id}`} className="min-w-0 font-normal">
                        {row(o)}
                      </Label>
                    </li>
                  ))}
                </ul>
              ) : (
                <RadioGroup value={chosen[0] ?? ""} onValueChange={(v) => setChosen([v])} className="gap-0 divide-y">
                  {shown.map((o) => (
                    <div key={o.id} className="flex items-start gap-2 px-3 py-2">
                      <RadioGroupItem id={`${id}-${o.id}`} value={o.id} className="mt-0.5" />
                      <Label htmlFor={`${id}-${o.id}`} className="min-w-0 font-normal">
                        {row(o)}
                      </Label>
                    </div>
                  ))}
                </RadioGroup>
              )}
            </div>
          </fieldset>
          {touched && chosen.length === 0 && <p className="text-xs font-medium text-red-700 dark:text-red-400">Choose at least one.</p>}
          {multiple && chosen.length > 0 && <p className="text-sm">{chosen.length} selected</p>}
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">{confirmLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveObjectDialog({ open, onOpenChange, world, obj }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; obj: DirectoryObject }) {
  const id = useId();
  const [target, setTarget] = useState(obj.parentId);
  const [failure, setFailure] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (target === obj.parentId) {
      onOpenChange(false);
      return;
    }
    const error = formAction(() => engine.moveObject(obj.id, target, UI), {
      message: `Moved ${obj.sam} to ${world.containers[target]?.name ?? target}.`,
      command: `Move-ADObject -Identity ${psDn(world, obj.id)} -TargetPath ${psQuote(containerDnOf(world, target))}`,
    });
    setFailure(error);
    if (!error) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Move {objectName(obj)}</DialogTitle>
          <DialogDescription>Currently in {world.containers[obj.parentId]?.name ?? obj.parentId}. Moving changes where delegated rights apply; it doesn't change group membership.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          <Field id={`${id}-target`} label="Move to">
            <ContainerSelect id={`${id}-target`} world={world} value={target} onChange={setTarget} />
          </Field>
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Move</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------ group form

export function NewGroupDialog({ open, onOpenChange, world, defaultContainerId, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; world: World; defaultContainerId: string; onCreated: (id: string) => void }) {
  const id = useId();
  const underGroups = defaultContainerId.startsWith("ou-groups-");
  const [name, setName] = useState("");
  const [scope, setScope] = useState<GroupScope>(defaultContainerId === "ou-groups-resource" ? "DomainLocal" : "Global");
  const [category, setCategory] = useState<GroupCategory>(defaultContainerId === "ou-groups-distribution" ? "Distribution" : "Security");
  const [containerId, setContainerId] = useState(underGroups ? defaultContainerId : "ou-groups-role");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const clean = name.trim();
    const next: Record<string, string> = {};
    if (!clean) next.name = "Enter a group name.";
    else if (!/^[A-Za-z0-9 ._-]{1,64}$/.test(clean)) next.name = "Use up to 64 letters, digits, spaces, dots, dashes or underscores.";
    else if (Object.values(world.groups).some((g) => g.sam.toLowerCase() === clean.toLowerCase())) next.name = `${clean} already exists.`;
    setErrors(next);
    if (Object.keys(next).length) return;
    const input: NewGroupInput = { name: clean, sam: clean, scope, category, parentId: containerId, description: description.trim() || undefined };
    let createdId: string | null = null;
    const error = formAction(
      () => {
        const created = engine.createGroup(input, UI);
        if ("id" in created) createdId = created.id;
      },
      {
        message: `Created group ${clean}.`,
        command: `New-ADGroup -Name ${psQuote(clean)} -GroupScope ${scope} -GroupCategory ${category} -Path ${psContainerDn(world, containerId)}${input.description ? ` -Description ${psQuote(input.description)}` : ""}`,
      },
    );
    setFailure(error);
    if (!error && createdId) {
      onOpenChange(false);
      onCreated(createdId);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New group</DialogTitle>
          <DialogDescription>Role groups are usually global; groups used in permissions are usually domain local.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={submit} className="grid gap-4">
          <TextField id={`${id}-name`} label="Group name" required value={name} onChange={setName} error={errors.name} mono />
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Scope</legend>
            <RadioGroup value={scope} onValueChange={(v) => setScope(v as GroupScope)} className="flex flex-wrap gap-4">
              {(["Global", "DomainLocal", "Universal"] as const).map((s) => (
                <div key={s} className="flex items-center gap-2">
                  <RadioGroupItem id={`${id}-scope-${s}`} value={s} />
                  <Label htmlFor={`${id}-scope-${s}`} className="font-normal">
                    {s === "DomainLocal" ? "Domain local" : s}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Type</legend>
            <RadioGroup value={category} onValueChange={(v) => setCategory(v as GroupCategory)} className="flex flex-wrap gap-4">
              {(["Security", "Distribution"] as const).map((c) => (
                <div key={c} className="flex items-center gap-2">
                  <RadioGroupItem id={`${id}-cat-${c}`} value={c} />
                  <Label htmlFor={`${id}-cat-${c}`} className="font-normal">
                    {c}
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>
          <Field id={`${id}-container`} label="Container" required>
            <ContainerSelect id={`${id}-container`} world={world} value={containerId} onChange={setContainerId} />
          </Field>
          <Field id={`${id}-description`} label="Description">
            <Textarea id={`${id}-description`} value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
          </Field>
          <FormError message={failure} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit">Create group</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

