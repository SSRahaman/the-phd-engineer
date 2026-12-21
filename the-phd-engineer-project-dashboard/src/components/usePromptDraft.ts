"use client";
import { useEffect, useRef, useState } from "react";

interface Draft { text: string; revision: string | null }
interface View { text: string; status: string; conflict?: Draft; retry?: boolean }
interface Actions { edit: (text: string) => void; sync: () => void; resolve: (local: boolean) => void }

/** Mount once per account/project/app. Only unconfirmed edits need browser storage. */
export function usePromptDraft(url: string, owner: string) {
  const [view, setView] = useState<View>();
  const actions = useRef<Actions | null>(null);
  useEffect(() => {
    const key = `phd:request:${owner}:${url}`;
    const headers = { "x-phd-draft-owner": owner, "content-type": "application/json" };
    let draft: Draft = { text: "", revision: null };
    let pending = false, busy = false, closed = false, local = false;
    let conflict: Draft | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstEdit = 0;
    try {
      const old = JSON.parse(localStorage.getItem(key) || "null");
      if (typeof old?.text === "string" && (old.revision === null || typeof old.revision === "string")) {
        draft = old;
        pending = local = true;
      }
    } catch { /* Private browsing may disable local storage. */ }

    function show(status: string, retry = false) {
      if (!closed) setView({ text: draft.text, conflict, status, retry });
    }

    function store() {
      try {
        if (pending) localStorage.setItem(key, JSON.stringify(draft));
        else localStorage.removeItem(key);
        local = pending;
      } catch { local = false; }
    }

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
          if (response.status === 400 || response.status === 413) {
            show("Draft too large to sync. Shorten it or copy it before leaving.");
            return;
          }
          throw new Error();
        }
        const remote: Draft = await response.json();
        if (closed) return;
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
        show(!pending ? "Could not check the dashboard." : local ? "Saved in this browser only." : "Not saved. Copy your text before leaving.", true);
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

    const flush = () => { if (pending) void sync(); };
    const visible = () => { if (document.hidden) flush(); else void sync(); };
    actions.current = { edit, resolve, sync };
    void sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visible);
    return () => {
      flush();
      closed = true;
      actions.current = null;
      clearTimeout(timer);
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [url, owner]);
  return { view, setRequest: (text: string) => actions.current?.edit(text),
    resolve: (local: boolean) => actions.current?.resolve(local), retry: () => actions.current?.sync() };
}
