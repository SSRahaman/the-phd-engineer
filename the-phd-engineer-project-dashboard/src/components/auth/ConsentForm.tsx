"use client";
import { useState } from "react";
import { explain, request } from "./api";
import { PermissionList, splitPermissions } from "./permissions";

export interface ConsentRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  redirectHost: string;
  scope: string[];
  state: string | null;
  challenge: string;
  resource: string | null;
}

const isLoopback = (host: string): boolean => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);

/**
 * The consent screen an MCP client sends a person to: who is asking, where the answer goes, what
 * it will be able to do — then Allow / Deny.
 *
 * >>> RULE: the app's NAME is its own claim and is worded as one ("says it is"). The address the
 * answer is sent to is the fact, so it is shown beside it.
 * >>> The decision is posted with the request's raw parameters and the server validates them
 * AGAIN: what this screen showed is the browser's, only what the handler checks is trusted. The
 * browser then goes where the SERVER says (`redirect`), never to an address built here.
 */
export function ConsentForm({ rq, who, mine, role }: { rq: ConsentRequest; who: string | null; mine: readonly string[]; role: string | null }) {
  const [busy, setBusy] = useState<"" | "allow" | "deny">("");
  const [error, setError] = useState("");
  const nothing = splitPermissions(rq.scope, mine).granted.length === 0;

  async function decide(approve: boolean) {
    if (busy) return;
    setBusy(approve ? "allow" : "deny"); setError("");
    const r = await request<{ redirect: string }>("POST", "/api/access/oauth/decision", {
      response_type: "code",
      client_id: rq.clientId,
      redirect_uri: rq.redirectUri,
      scope: rq.scope.join(" "),
      code_challenge: rq.challenge,
      code_challenge_method: "S256",
      state: rq.state ?? undefined,
      resource: rq.resource ?? undefined,
      approve,
    });
    if (!r.ok || !r.data?.redirect) { setBusy(""); setError(explain(r, "Your answer was not saved.")); return; }
    // Stays busy until the app's own page replaces this one, so the answer cannot be sent twice.
    window.location.assign(r.data.redirect);
  }

  return (
    <div className="stack">
      <p>An app that says it is <span className="row-title">{rq.clientName}</span> is asking to use this workspace.</p>
      <dl className="facts">
        <dt>Answer goes to</dt>
        <dd><span className="mono">{rq.redirectHost}</span>{isLoopback(rq.redirectHost) ? " (this computer)" : ""}</dd>
        {who && <><dt>Acts as</dt><dd>{who}</dd></>}
      </dl>
      <div className="stack-sm">
        <h2 className="label">It will be able to</h2>
        <PermissionList asked={rq.scope} mine={mine} role={role} />
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="cluster">
        <button type="button" className="btn btn-primary" disabled={Boolean(busy) || nothing} onClick={() => void decide(true)}>{busy === "allow" ? "Returning to the app" : "Allow"}</button>
        <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void decide(false)}>{busy === "deny" ? "Returning to the app" : "Deny"}</button>
      </div>
      <p className="hint">You can disconnect it at any time in Access, under Connected apps.</p>
    </div>
  );
}
