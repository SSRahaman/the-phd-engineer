"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";
import { Download, Ellipsis, Pencil, Star, Trash2 } from "lucide-react";
import type { StoredTurn } from "@/lib/claude/sync";
import { NO_PROJECT, plural, sessionTitle } from "@/lib/fmt";
import { useLive } from "@/lib/useLive";
import { usePageShown } from "@/lib/useRefresh";
import { failure, refusal, send } from "@/components/board/api";
import { toast } from "@/components/Toaster";
import { Tooltip } from "@/components/Tooltip";
import { CopyButton } from "@/components/ui/CopyButton";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { MenuButton } from "@/components/ui/Menu";
import { PageHeader } from "@/components/ui/PageHeader";
import { RelativeTime } from "@/components/ui/RelativeTime";
import { Spinner } from "@/components/ui/Spinner";
import { StatusDot, type DotTone } from "@/components/ui/StatusDot";
import { Swatch } from "@/components/ui/Swatch";
import { getJson } from "@/components/ui/useFetched";
import type { SessionRow } from "./SessionList";

/*
  One session: its facts, the marks a person put on it (a name, a star), and the conversation.

  >>> Turns are APPEND-ONLY and numbered (`seq` 0, 1, 2 …). The page arrives with the newest
  TURN_PAGE; "Show earlier" asks for the block that ends where the loaded ones begin, and the live
  feed asks for what came after the last one. Neither ever re-reads what is on screen, so a live
  update cannot move what the person is reading.
  >>> A transcript is DATA — text the model and its tools produced. It is shown as plain text,
  never as HTML or rendered Markdown.
  >>> Deleting drops the SYNCED COPY. The transcript on the machine is untouched, and images that
  were pasted into it stay under Files; the confirmation says so.
*/

/** How many earlier turns "Show earlier" asks for. */
const TURN_PAGE = 40;

const STATE: Record<SessionRow["status"], { tone: DotTone; label: string }> = {
  active: { tone: "ok", label: "Active" },
  idle: { tone: "muted", label: "Idle" },
  ended: { tone: "muted", label: "Ended" },
};

interface TurnsReply { turns: StoredTurn[]; turnCount: number; status: SessionRow["status"] }

/** An image pasted into the prompt. Its file can have been deleted under Files since. */
function PastedImage({ url, onOpen }: { url: string; onOpen: (url: string) => void }) {
  const [missing, setMissing] = useState(false);
  if (missing) return <span className="pic pic-lg meta">Deleted</span>;
  return (
    <button type="button" className="pic pic-lg" aria-label="Open the pasted image" onClick={() => onOpen(url)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="" loading="lazy" decoding="async" onError={() => setMissing(true)} />
    </button>
  );
}

export function SessionView({ session: initial, mine, project, initialTurns }: {
  session: SessionRow;
  /** The reader's devices may continue it. Another person's session is for reading. */
  mine: boolean;
  project: { id: string; name: string; brandColor: string | null } | null;
  initialTurns: StoredTurn[];
}) {
  const router = useRouter();
  const id = initial.id;
  const [session, setSession] = useState(initial);
  const [turns, setTurns] = useState(initialTurns);
  const [gone, setGone] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  /** The newer turns could not be read. */
  const [unread, setUnread] = useState<{ status: number; busy: boolean } | null>(null);
  // The newest seq already asked for — advanced here, not from state, so two events in a row do not ask for the same turns.
  const cursor = useRef(initialTurns.length ? initialTurns[initialTurns.length - 1].seq : -1);
  const pulling = useRef(false);
  const again = useRef(false);
  const leaving = useRef(false);

  const pull = useCallback(async () => {
    if (pulling.current) { again.current = true; return; }
    pulling.current = true;
    setUnread((u) => u && { ...u, busy: true });
    try {
      for (;;) {
        const { data: body, status } = await getJson<TurnsReply>(`/api/claude/sessions/${id}/turns?after=${cursor.current}&limit=200`, "no-store");
        if (status === 404) { setGone(true); return; }
        setUnread(body ? null : { status: status ?? 0, busy: false });
        if (!body) return;
        const fresh = body.turns.filter((t) => t.seq > cursor.current);
        if (fresh.length) {
          cursor.current = fresh[fresh.length - 1].seq;
          setTurns((old) => [...old, ...fresh.filter((t) => !old.some((o) => o.seq === t.seq))]);
        }
        const lastTs = [...fresh].reverse().find((t) => t.ts)?.ts;
        setSession((s) => ({ ...s, status: body.status, turnCount: body.turnCount, lastActivityAt: lastTs && lastTs > s.lastActivityAt ? lastTs : s.lastActivityAt }));
        if (body.turns.length < 200) return;
      }
    } finally {
      pulling.current = false;
      if (again.current) { again.current = false; void pull(); }
    }
  }, [id]);

  const refreshMarks = useCallback(async () => {
    const { data: body } = await getJson<{ session: SessionRow }>(`/api/claude/sessions/${id}?turns=1`, "no-store");
    if (body) setSession((s) => ({ ...s, name: body.session.name, starred: body.session.starred }));
  }, [id]);

  useLive({ areas: ["claude"] }, (ev) => {
    if (ev.action !== "resync" && ev.entityId !== id) return;
    if (ev.action === "delete") { if (!leaving.current) setGone(true); return; }
    if (ev.action === "update" || ev.action === "resync") void refreshMarks();
    if (ev.action !== "update") void pull();
  });
  usePageShown(initialTurns, (kept) => { if (kept) { void refreshMarks(); void pull(); } });

  async function showEarlier() {
    const first = turns[0]?.seq ?? 0;
    const n = Math.min(TURN_PAGE, first);
    if (n <= 0) return;
    setLoadingEarlier(true);
    const { data: body, status } = await getJson<TurnsReply>(`/api/claude/sessions/${id}/turns?after=${first - n - 1}&limit=${n}`, "no-store");
    setLoadingEarlier(false);
    if (!body) { toast(failure("The earlier turns could not be loaded.", { ok: false, status: status ?? 0, data: null, error: null }), "error"); return; }
    setTurns((old) => [...body.turns.filter((t) => t.seq < (old[0]?.seq ?? Infinity)), ...old]);
  }

  async function star() {
    const starred = !session.starred;
    setSession((s) => ({ ...s, starred }));
    const reply = await send("PATCH", `/api/claude/sessions/${id}`, { starred });
    if (!reply.ok) { setSession((s) => ({ ...s, starred: !starred })); toast(failure("The star was not saved.", reply), "error"); }
  }
  async function rename() {
    const name = draft.trim();
    setBusy(true);
    const reply = await send("PATCH", `/api/claude/sessions/${id}`, { name });
    setBusy(false);
    if (!reply.ok) { toast(failure("The name was not saved.", reply), "error"); return; }
    setSession((s) => ({ ...s, name: name || null }));
    setRenaming(false);
  }
  async function remove() {
    setBusy(true);
    leaving.current = true;
    const reply = await send("DELETE", `/api/claude/sessions/${id}`);
    setBusy(false);
    if (!reply.ok) { leaving.current = false; toast(refusal("The session was not deleted.", reply), "error"); return; }
    toast("The synced copy of the session was deleted.", "success");
    router.push("/sessions");
  }

  if (gone) {
    return (
      <>
        <PageHeader title="Session" back={{ href: "/sessions", label: "Sessions" }} />
        <div className="panel">
          <EmptyState title="This session was deleted." action={<Link className="btn" href="/sessions">All sessions</Link>} />
        </div>
      </>
    );
  }

  const title = sessionTitle(session);
  const state = STATE[session.status] ?? STATE.idle;
  const earlier = turns[0]?.seq ?? 0;
  const command = `phd sessions open ${id}`;

  return (
    <>
      <PageHeader
        title={title}
        back={{ href: "/sessions", label: "Sessions" }}
        meta={
          <span className="row-meta">
            <StatusDot tone={state.tone} label={state.label} />
            {project
              ? <Link className="title-line link" href={`/projects/${project.id}?tab=sessions`}><Swatch color={project.brandColor} />{project.name}</Link>
              : <span>{NO_PROJECT}</span>}
            {session.deviceName && <span>{session.deviceName}</span>}
            {session.gitBranch && <span className="mono">{session.gitBranch}</span>}
            <span>{plural(session.turnCount, "turn")}</span>
            <span>Last activity <RelativeTime iso={session.lastActivityAt} /></span>
          </span>
        }
        actions={<>
          <Tooltip label={session.starred ? "Remove the star" : "Star"}>
            <button type="button" className="icon-btn star-btn" aria-pressed={session.starred} aria-label="Starred" onClick={() => void star()}><Star size={16} aria-hidden /></button>
          </Tooltip>
          <a className="btn" href={`/api/claude/sessions/${id}/raw`} download><Download size={14} aria-hidden /> Download transcript</a>
          <MenuButton label="More options" items={[
            { id: "rename", label: "Rename", icon: <Pencil size={14} aria-hidden />, onSelect: () => { setDraft(session.name ?? ""); setRenaming(true); } },
            { id: "delete", label: "Delete session", icon: <Trash2 size={14} aria-hidden />, danger: true, onSelect: () => setDeleting(true) },
          ]}>
            <Ellipsis size={16} aria-hidden />
          </MenuButton>
        </>}
      />

      <div className="stack">
        <section className="panel" aria-label="Where it is and how to continue it">
          <dl className="facts">
            <dt>Session ID</dt>
            <dd className="row"><span className="mono">{id}</span><CopyButton text={id} name="Copy session ID" /></dd>
            {session.cwd && <><dt>Folder</dt><dd className="mono">{session.cwd}</dd></>}
            {mine && <>
              <dt>Continue it</dt>
              <dd>
                <div className="command"><code>{command}</code><CopyButton text={command} name="Copy command" /></div>
                <p className="meta">{project
                  ? "Run this in a terminal on any of your computers. On another computer, a folder has to be linked to the project first."
                  : "Run this in a terminal on the computer where the conversation began."} It needs <code>phd</code> 0.3.10 or newer.</p>
              </dd>
            </>}
          </dl>
        </section>

        {unread && <LoadFailed what="The session" stale {...unread} onRetry={() => void pull()} />}
        {turns.length === 0 ? (
          <div className="panel"><EmptyState title="No turns have been synced yet." /></div>
        ) : (
          <div className="stack">
            {(earlier > 0 || turns.length > 6) && (
              <div className="cluster">
                {earlier > 0 && <button type="button" className="btn" disabled={loadingEarlier} onClick={() => void showEarlier()}>Show earlier</button>}
                {earlier > 0 && (loadingEarlier ? <Spinner label="Loading earlier turns" /> : <span className="meta">{plural(earlier, "earlier turn")}</span>)}
                <a className="btn btn-ghost" href="#latest-turn">Go to the latest turn</a>
              </div>
            )}
            <ol className="turns" aria-label="Conversation">
              {turns.map((t, i) => (
                <li key={t.seq} id={i === turns.length - 1 ? "latest-turn" : undefined} className={`turn turn-${t.role}`}>
                  <div className="turn-head">
                    <span className="turn-who">{t.role === "user" ? "Prompt" : "Claude"}</span>
                    {t.ts && <RelativeTime iso={t.ts} />}
                  </div>
                  {t.attachments.length > 0 && (
                    <div className="cluster">{t.attachments.map((url) => <PastedImage key={url} url={url} onOpen={setImage} />)}</div>
                  )}
                  {t.text && <div className="turn-text">{t.text}</div>}
                  {t.tools.length > 0 && (
                    <ul className="turn-tools" aria-label="Tools called">
                      {t.tools.map((name) => <li key={name}><span>Tool</span><span className="mono truncate">{name}</span></li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      <Dialog open={image !== null} onClose={() => setImage(null)} title="Pasted image" wide
        footer={image && <a className="btn" href={image} target="_blank" rel="noreferrer">Open original</a>}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {image && <div className="preview"><img src={image} alt="Image pasted into the prompt" /></div>}
      </Dialog>

      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename session"
        footer={<>
          <button type="submit" form="rename-session" className="btn btn-primary" disabled={busy}>Save</button>
          <button type="button" className="btn" onClick={() => setRenaming(false)}>Cancel</button>
        </>}>
        <form id="rename-session" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <Field label="Name" hint="Leave it empty to show its name from Claude Code, or the first prompt.">
            <input className="input" data-autofocus maxLength={120} value={draft} onChange={(e) => setDraft(e.target.value)} />
          </Field>
        </form>
      </Dialog>

      <Dialog open={deleting} onClose={() => setDeleting(false)} title="Delete this session?"
        footer={<>
          <button type="button" className="btn btn-danger-solid" disabled={busy} onClick={() => void remove()}>Delete session</button>
          <button type="button" className="btn" data-autofocus onClick={() => setDeleting(false)}>Cancel</button>
        </>}>
        <p>The synced copy is removed from the dashboard. The transcript on the device is not touched, and images pasted into it stay under Files.</p>
      </Dialog>
    </>
  );
}
