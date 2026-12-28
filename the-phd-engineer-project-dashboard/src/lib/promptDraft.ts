import { draftOf, keepDraft, settleDraft } from "./drafts";

/*
  The request of the Prompt tab. It saves itself: this browser keeps every key at once (lib/drafts.ts), the
  dashboard has the words a moment later, and the person's other computers read them there.

  >>> RULE: the browser forgets the words only when the dashboard has confirmed them.
  >>> RULE: a draft has exactly these two fields. The whole of it is sent, and the route refuses a third one.

  The page opens it through components/usePromptDraft.ts. How it works: docs/drafts.md.
*/

export interface PromptDraft { text: string; revision: string | null }
export interface PromptView { text: string; status: string; conflict?: PromptDraft; retry?: boolean }

const TOO_LARGE = "This request is too long for the dashboard: 120,000 characters is the most. Shorten it, or copy it before leaving.", NOT_YOU = "Reload after signing in.", DELETED = "This project was deleted. Copy your text before leaving.";
/**
 * What the page says when the server answered and refused.
 * >>> RULE: a refusal is not a lost line (#card1555). The same words get the same answer, so nothing asks again by
 * itself. It was asked every ten seconds for ever.
 */
const REFUSED: Record<number, string> = { 400: TOO_LARGE, 413: TOO_LARGE, 401: NOT_YOU, 403: NOT_YOU, 404: DELETED };

/**
 * >>> WHY: until 27 Dec 2026 a tab that opened Sessions first did not know who was signed in (#card1555). It kept the
 * words under "local", and every save was refused. The person who is signed in gets them, once. They are then
 * saved like any other words, so a newer text on the dashboard is shown beside them.
 */
function wordsFromBefore(owner: string, url: string): PromptDraft | null {
  const found = owner ? draftOf<PromptDraft>("local", url)?.value : null;
  if (!found) return null;
  const words = found.text.trim() ? { text: found.text, revision: null } : null;
  if (!words || keepDraft(owner, url, words)) keepDraft("local", url, null);
  return words;
}

/** Open the request at `url` for this person. `onView` is told what the page shows. Call `close` when it is left. */
export function openPromptDraft(url: string, owner: string, onView: (view: PromptView) => void) {
  const headers = { "x-phd-draft-owner": owner, "content-type": "application/json" };
  const unsaved = draftOf<PromptDraft>(owner, url)?.value ?? wordsFromBefore(owner, url);
  let draft: PromptDraft = unsaved ?? { text: "", revision: null };
  let pending = !!unsaved, busy = false, closed = false, kept = true;
  let conflict: PromptDraft | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstEdit = 0;

  function show(status: string, retry = false) {
    if (!closed) onView({ text: draft.text, conflict, status, retry });
  }
  function store() { kept = keepDraft(owner, url, pending ? draft : null); }

  function edit(text: string) {
    draft = { ...draft, text };
    pending = true;
    store();
    show(conflict ? "Another device saved a different draft." : "Saving…");
    if (conflict) return;
    // A long stretch of continuous typing must also reach the server.
    firstEdit ||= Date.now();
    clearTimeout(timer);
    timer = setTimeout(sync, Math.min(400, Math.max(0, firstEdit + 2000 - Date.now())));
  }

  async function sync() {
    if (busy || conflict || closed) return;
    clearTimeout(timer);
    firstEdit = 0;
    busy = true;
    const sent = draft;
    const writing = pending;
    if (pending) show("Saving…");
    try {
      const response = await fetch(url, {
        headers, cache: "no-store", signal: AbortSignal.timeout(15000),
        ...(writing ? { method: "PUT", body: JSON.stringify(sent), keepalive: sent.text.length < 15000 } : {}),
      });
      if (!response.ok && response.status !== 409) {
        const refused = REFUSED[response.status];
        if (!refused) throw new Error();
        show(refused);
        return;
      }
      const remote: PromptDraft = await response.json();
      if (closed) {
        // Left while this save was on its way. Kept with its old revision, it would look like another device's draft.
        if (writing && response.ok) settleDraft<PromptDraft>(owner, url, sent, (since) => ({ ...since, revision: remote.revision }));
        return;
      }
      if (response.status === 409 && remote.text !== draft.text) {
        conflict = remote;
        show("Another device saved a different draft.");
        return;
      }
      // A read or an earlier save can finish while the user is still typing.
      if (pending && sent !== draft && remote.text !== draft.text) {
        if (writing) {
          draft = { ...draft, revision: remote.revision };
          store();
        }
        timer = setTimeout(sync, 0);
        return;
      }
      draft = remote;
      pending = false;
      if (writing) store();
      show(remote.revision ? "Saved to dashboard" : "Saves automatically");
    } catch {
      if (closed) return;
      show(!pending ? "Could not check the dashboard." : kept ? "Saved in this browser only." : "Not saved. Copy your text before leaving.", true);
      if (pending) timer = setTimeout(sync, 10000);
    } finally { busy = false; }
  }

  function resolve(keepLocal: boolean) {
    if (!conflict) return;
    draft = keepLocal ? { ...draft, revision: conflict.revision } : conflict;
    pending = keepLocal;
    conflict = undefined;
    store();
    if (pending) void sync();
    else show("Saved to dashboard");
  }

  /** The page is hidden or left: what is not on the dashboard goes there now. */
  function flush() { if (pending) void sync(); }
  function close() { flush(); closed = true; clearTimeout(timer); }

  void sync();
  return { edit, sync, resolve, flush, close };
}
