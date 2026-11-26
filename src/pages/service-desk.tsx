import { useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { CircleCheckIcon, CircleXIcon, InboxIcon, LightbulbIcon, RotateCcwIcon } from "lucide-react";
import { LiveStatus } from "@/components/live-status";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "@/hooks/use-confirm";
import { getObject } from "@/lab/directory";
import { scenarioById } from "@/lab/scenarios";
import type { CheckResult, ReviewItem, Ticket, World } from "@/lab/types";
import { errorText, labAction } from "@/lib/lab-actions";
import { runInConsole } from "@/lib/lab-checks";
import { formatDateTime, formatRelative } from "@/lib/lab-format";
import { objectName } from "@/lib/object-status";
import { useUiStore } from "@/lib/store";
import { PRIORITY_TONE, TICKET_STATUS_TONE, type Tone } from "@/lib/tone";
import { cn } from "@/lib/utils";
import { engine, useWorld } from "@/state/lab";

const DESK = { source: "Service Desk" } as const;
const REVIEW_TONE: Record<ReviewItem["tone"], Tone> = { good: "success", attention: "warning", info: "info" };
const REVIEW_LABEL: Record<ReviewItem["tone"], string> = { good: "Good", attention: "Look again", info: "Note" };

function Checks({ checks }: { checks: CheckResult[] }) {
  return (
    <ul className="divide-y rounded-md border">
      {checks.map((c) => (
        <li key={c.id} className="flex items-start gap-2 px-3 py-2 text-sm">
          {c.passed ? (
            <CircleCheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
          ) : (
            <CircleXIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-red-700 dark:text-red-400" />
          )}
          <span className="min-w-0 flex-1">
            <span className="font-medium">
              {c.passed ? "Met: " : "Not met: "}
              {c.label}
            </span>
            <span className="block text-xs break-words">{c.evidence}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function PersonLink({ world, id }: { world: World; id: string }) {
  const navigate = useNavigate();
  const show = useUiStore((s) => s.showInDirectory);
  const obj = getObject(world, id);
  if (!obj) return <span>Account no longer exists</span>;
  return (
    <button
      type="button"
      className="rounded text-left text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => {
        show(obj.id, obj.parentId);
        navigate("/");
      }}
    >
      {objectName(obj)} ({obj.sam})
    </button>
  );
}

function OpenComputerButton({ id, name }: { id: string; name: string }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        useUiStore.getState().showInInfrastructure(id);
        navigate("/infrastructure");
      }}
    >
      Open {name} in Infrastructure
    </Button>
  );
}

function TicketLinkButton({ world, link }: { world: World; link: NonNullable<Ticket["links"]>[number] }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        if (link.route === "/" && link.select) {
          const obj = getObject(world, link.select);
          if (obj) useUiStore.getState().showInDirectory(obj.id, obj.parentId);
          navigate("/");
          return;
        }
        const sep = link.route.includes("?") ? "&" : "?";
        navigate(link.select ? `${link.route}${sep}select=${encodeURIComponent(link.select)}` : link.route);
      }}
    >
      {link.label}
    </Button>
  );
}

function TicketDetail({ world, ticket }: { world: World; ticket: Ticket }) {
  const confirm = useConfirm();
  const scenario = scenarioById(ticket.scenarioId);
  const nowMs = engine.now();
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [summary, setSummary] = useState("");
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [noteCount, setNoteCount] = useState(0);
  const noteId = useId();
  const summaryId = useId();
  const resolved = ticket.status === "Resolved";
  const assignee = ticket.assigneeId ? getObject(world, ticket.assigneeId) : undefined;
  const affected = ticket.affectedIds[0] ? getObject(world, ticket.affectedIds[0]) : undefined;

  const addNote = (event: FormEvent) => {
    event.preventDefault();
    if (!note.trim()) return;
    try {
      engine.addTicketNote(ticket.id, note, DESK);
      setNote("");
      setNoteError(null);
      setNoteCount((n) => n + 1);
    } catch (error) {
      setNoteError(errorText(error));
    }
  };

  const resolve = (event: FormEvent) => {
    event.preventDefault();
    if (!summary.trim()) {
      setResolveError("Describe what you found and changed.");
      return;
    }
    try {
      const result = engine.resolveTicket(ticket.id, summary, DESK);
      if (result.resolved) {
        setResolveError(null);
        setSummary("");
        useUiStore.getState().announce(`${ticket.id} resolved. All ${result.checks.length} checks met.`);
      } else {
        const failed = result.checks.filter((c) => !c.passed).length;
        setResolveError(`Not resolved: ${failed} of ${result.checks.length} checks aren't met yet. The evidence is below.`);
      }
    } catch (error) {
      setResolveError(errorText(error));
    }
  };

  const restart = async () => {
    const ok = await confirm({
      title: `Restart ${ticket.id}?`,
      description: "The scenario's root cause is planted again in the current lab and the ticket reopens. Other directory changes are kept.",
      confirmLabel: "Restart scenario",
    });
    if (!ok) return;
    labAction(() => engine.restartScenario(ticket.id), { message: `${ticket.id} restarted.` });
    setResolveError(null);
  };

  const hints = scenario?.hints ?? [];

  return (
    <article aria-labelledby="ticket-title" className="space-y-6">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="ns-mono text-sm font-medium">{ticket.id}</span>
          <StatusBadge tone={TICKET_STATUS_TONE[ticket.status]}>Status: {ticket.status}</StatusBadge>
          <StatusBadge tone={PRIORITY_TONE[ticket.priority]}>Priority: {ticket.priority}</StatusBadge>
        </div>
        <h2 id="ticket-title" className="text-xl font-semibold break-words">
          {ticket.title}
        </h2>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Reported by</dt>
            <dd>
              <PersonLink world={world} id={ticket.reporterId} />
            </dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Assigned to</dt>
            <dd>{assignee ? `${objectName(assignee)} (${assignee.sam})` : "Unassigned"}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Category</dt>
            <dd>{ticket.category}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Impact / urgency</dt>
            <dd>
              {ticket.impact} / {ticket.urgency}
            </dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">Logged</dt>
            <dd>
              {formatDateTime(ticket.created)} via {ticket.channel}
            </dd>
          </div>
          {scenario && (
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-muted-foreground">Skills</dt>
              <dd>{scenario.skills.join(", ")}</dd>
            </div>
          )}
        </dl>
        <div className="flex flex-wrap gap-2">
          {ticket.status === "New" && (
            <Button
              size="sm"
              onClick={() => labAction(() => engine.startTicket(ticket.id, DESK), { message: `${ticket.id} assigned to ${engine.actor()?.sam ?? "you"} and in progress.` })}
            >
              Start work
            </Button>
          )}
          {ticket.affectedIds
            .map((id) => world.computers[id])
            .filter(Boolean)
            .map((c) => (
              <OpenComputerButton key={c.id} id={c.id} name={c.cn} />
            ))}
          {(ticket.links ?? []).map((link) => (
            <TicketLinkButton key={link.label} world={world} link={link} />
          ))}
          {affected && affected.kind === "user" && (
            <Button size="sm" variant="outline" onClick={() => runInConsole(`Get-ADUser -Identity ${affected.sam} -Properties Department,Title,Enabled,MemberOf`)}>
              Look up {affected.sam} in console
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void restart()}>
            <RotateCcwIcon aria-hidden="true" />
            Restart scenario
          </Button>
        </div>
      </header>

      <section aria-labelledby="ticket-thread" className="space-y-3">
        <h3 id="ticket-thread" className="text-sm font-semibold">
          Conversation and work notes
        </h3>
        <ol className="space-y-3">
          <li className="rounded-md border bg-card p-3 text-sm">
            <p className="mb-1 text-xs">
              <span className="font-medium">{getObject(world, ticket.reporterId)?.sam ?? "Customer"}</span> · {formatDateTime(ticket.created)}
            </p>
            <p className="break-words whitespace-pre-wrap">{ticket.description}</p>
          </li>
          {ticket.notes.map((n, i) => (
            <li key={`${n.at}-${i}`} className={cn("rounded-md border p-3 text-sm", n.kind === "work" ? "bg-card" : "bg-muted")}>
              <p className="mb-1 text-xs">
                <span className="font-medium">{n.kind === "system" ? "System" : n.author}</span>
                {n.kind === "work" ? " · work note" : ""} · <time dateTime={n.at}>{formatRelative(n.at, nowMs)}</time>
              </p>
              <p className="break-words whitespace-pre-wrap">{n.text}</p>
            </li>
          ))}
        </ol>
        {!resolved && (
          <form onSubmit={addNote} className="space-y-2">
            <Label htmlFor={noteId}>Work note</Label>
            <Textarea id={noteId} value={note} onChange={(e) => setNote(e.target.value)} rows={3} aria-describedby={noteError ? `${noteId}-error` : undefined} />
            {noteError && (
              <p id={`${noteId}-error`} className="text-xs font-medium text-red-700 dark:text-red-400">
                {noteError}
              </p>
            )}
            <Button type="submit" size="sm" variant="outline" disabled={!note.trim()}>
              Add work note
            </Button>
            <LiveStatus>{noteCount > 0 ? `Work note added. Note ${noteCount} saved.` : ""}</LiveStatus>
          </form>
        )}
      </section>

      {hints.length > 0 && (
        <section aria-labelledby="ticket-hints" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="ticket-hints" className="mr-auto text-sm font-semibold">
              Hints ({ticket.hintsRevealed} of {hints.length} used)
            </h3>
            {!resolved && ticket.hintsRevealed < hints.length && (
              <Button size="sm" variant="outline" onClick={() => labAction(() => engine.revealHint(ticket.id, DESK), { message: `Hint ${ticket.hintsRevealed + 1} shown.` })}>
                <LightbulbIcon aria-hidden="true" />
                Show hint {ticket.hintsRevealed + 1}
              </Button>
            )}
          </div>
          {ticket.hintsRevealed > 0 && (
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              {hints.slice(0, ticket.hintsRevealed).map((h) => (
                <li key={h} className="break-words">
                  {h}
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <section aria-labelledby="ticket-resolve" className="space-y-3">
        <h3 id="ticket-resolve" className="text-sm font-semibold">
          {resolved ? "Resolution" : "Verify and resolve"}
        </h3>
        {resolved && ticket.resolution ? (
          <div className="space-y-4">
            <p className="text-sm break-words">
              Resolved by {ticket.resolution.by} {formatRelative(ticket.resolution.at, nowMs)}: {ticket.resolution.summary}
            </p>
            <Checks checks={ticket.resolution.checks} />
            <div className="space-y-2">
              <h4 className="text-sm font-semibold">Review</h4>
              <ul className="space-y-2">
                {ticket.resolution.review.map((r) => (
                  <li key={r.title} className="flex flex-wrap items-start gap-2 text-sm">
                    <StatusBadge tone={REVIEW_TONE[r.tone]}>{REVIEW_LABEL[r.tone]}</StatusBadge>
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{r.title}</span>
                      <span className="block break-words">{r.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <form onSubmit={resolve} className="space-y-2" noValidate>
            <Label htmlFor={summaryId}>Resolution summary</Label>
            <Textarea
              id={summaryId}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              rows={3}
              aria-describedby={`${summaryId}-hint`}
              aria-invalid={resolveError && !summary.trim() ? true : undefined}
            />
            <p id={`${summaryId}-hint`} className="text-xs text-muted-foreground">
              Resolving runs the scenario's checks against the live lab state and audit log; the ticket closes only if they're all met.
            </p>
            {resolveError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription className="whitespace-normal">{resolveError}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="sm">
              Verify and resolve
            </Button>
          </form>
        )}
        {!resolved && ticket.lastVerification && (
          <div className="space-y-2">
            <p className="text-sm">Last verification {formatRelative(ticket.lastVerification.at, nowMs)}:</p>
            <Checks checks={ticket.lastVerification.checks} />
          </div>
        )}
      </section>
    </article>
  );
}

export function ServiceDeskPage() {
  const world = useWorld();
  const tickets = Object.values(world.tickets).sort((a, b) => b.updated.localeCompare(a.updated));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = tickets.find((t) => t.id === selectedId) ?? tickets[0];
  const nowMs = engine.now();

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <section aria-labelledby="queue-title" className="border-b lg:w-80 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-b-0">
        <div className="p-4 pb-2">
          <h1 id="queue-title" className="text-xl font-semibold">
            Service Desk
          </h1>
          <p className="text-sm">{tickets.filter((t) => t.status !== "Resolved").length} open</p>
        </div>
        {tickets.length === 0 ? (
          <EmptyState
            icon={InboxIcon}
            title="No tickets"
            action={
              <Button size="sm" variant="outline" onClick={() => labAction(() => engine.resetLab(), { message: "Lab reset to the baseline." })}>
                Reset the lab
              </Button>
            }
          />
        ) : (
          <ul className="space-y-1 p-2">
            {tickets.map((t) => {
              const current = t.id === selected?.id;
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    aria-current={current ? "true" : undefined}
                    onClick={() => setSelectedId(t.id)}
                    className={cn(
                      "w-full space-y-1 rounded-md border p-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      current ? "border-primary bg-primary/10" : "hover:bg-muted",
                    )}
                  >
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="ns-mono text-xs font-medium">{t.id}</span>
                      <StatusBadge tone={TICKET_STATUS_TONE[t.status]}>{t.status}</StatusBadge>
                      <StatusBadge tone={PRIORITY_TONE[t.priority]}>{t.priority}</StatusBadge>
                    </span>
                    <span className="block font-medium break-words">{t.title}</span>
                    <span className="block text-xs">Updated {formatRelative(t.updated, nowMs)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section aria-label="Ticket" className="min-w-0 flex-1 p-4 md:p-6 lg:overflow-y-auto">
        {selected && <TicketDetail key={selected.id} world={world} ticket={selected} />}
      </section>
    </div>
  );
}
