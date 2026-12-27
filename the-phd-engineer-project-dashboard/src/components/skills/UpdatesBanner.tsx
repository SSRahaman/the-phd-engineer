"use client";
import Link from "next/link";
import { useState } from "react";
import { plural } from "@/lib/fmt";
import { useRefresh } from "@/lib/useRefresh";
import { failure, LONG_MS, send } from "@/components/board/api";
import { toast } from "@/components/Toaster";
import { publishAllMessage } from "./skillView";

/*
  "3 skills have updates waiting" — and the ONE click that publishes them.

  >>> WHY one click and no "are you sure?": publishing is not destructive. The version before
  stays in the list and "Publish this version" brings it back. What must not happen by accident is
  publishing something that needs a look — and the server leaves those out of "update all"
  (allowed-tools, hooks, a command that runs on load, a file that looks like a secret). The toast
  names them.
  >>> RULE: the button is shown only to the owner. A member sees the count and "Review", and is
  told who decides; a token never sees this page.
*/
export function UpdatesBanner({ waiting, review, canPublish, filtered }: {
  /** skills with a version waiting */
  waiting: number;
  /** how many of those need a look first */
  review: number;
  canPublish: boolean;
  /** the list below already shows only the waiting ones (so "Review" would lead where the person is) */
  filtered: boolean;
}) {
  const refresh = useRefresh();
  const [busy, setBusy] = useState(false);
  const ready = waiting - review;

  async function updateAll() {
    setBusy(true);
    // One after the other, about a quarter of a second each: with a hundred waiting, half a minute is over before the answer.
    const reply = await send<{ published: { name: string }[]; needsReview: { name: string }[] }>("POST", "/api/skills/publish-all", undefined, LONG_MS);
    setBusy(false);
    if (!reply.ok || !reply.data) { toast(failure("The skills were not updated.", reply), "error"); return; }
    const said = publishAllMessage(reply.data);
    toast(said.text, said.type);
    refresh();
  }

  return (
    <div className="notice notice-accent notice-action" role="status">
      <span>
        <strong>{plural(waiting, "update request")} {waiting === 1 ? "is" : "are"} waiting.</strong>{" "}
        {review > 0 ? `${review === waiting ? (review === 1 ? "It needs" : "They need") : `${review} of them ${review === 1 ? "needs" : "need"}`} a look before publishing.` : `Nothing uses ${waiting === 1 ? "it" : "them"} until ${canPublish ? "you publish" : "the owner publishes"} ${waiting === 1 ? "it" : "them"}.`}
      </span>
      {!filtered && <Link className="btn btn-sm" href="/skills?show=waiting">Review</Link>}
      {canPublish && ready > 0 && (
        <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void updateAll()}>
          {busy ? "Updating…" : ready === 1 ? "Update it" : `Update all ${ready}`}
        </button>
      )}
    </div>
  );
}
