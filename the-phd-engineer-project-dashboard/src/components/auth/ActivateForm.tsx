"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Field } from "../ui/Field";
import { useEarlyWords } from "../ui/useEarlyWords";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { explain, request } from "./api";
import { PermissionList, splitPermissions } from "./permissions";
import { Told } from "./Told";

interface DeviceRequest { userCode: string; clientName: string; scope: string[]; createdAt: string; ip: string | null }
type Step = { at: "code" } | { at: "confirm"; request: DeviceRequest } | { at: "done"; approved: boolean };

/** What was typed → `BCDF-GHJK` as far as it goes (letters and digits only, upper-case, a hyphen after four). */
function formatCode(raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

/**
 * Approve a device: the code from the terminal → what is asking → Approve / Deny.
 *
 * >>> A code that arrives in the link (`/activate?code=`) is looked up at once, but it is still
 * SHOWN BACK to be compared with the terminal before anything is approved: a link is something
 * another person can send, and the code on your own screen is the proof it is your request.
 * >>> WHY the look-up goes through `GET /api/access/device` and not the store: that route counts
 * wrong codes per person. A code is short enough to read off a terminal, so guessing is bounded.
 */
export function ActivateForm({ initialCode, who, mine, role }: { initialCode: string; who: string | null; mine: readonly string[]; role: string | null }) {
  const first = formatCode(initialCode);
  const [code, setCode] = useState(first);
  const [step, setStep] = useState<Step>({ at: "code" });
  const [busy, setBusy] = useState<"" | "lookup" | "approve" | "deny">(first.length === 9 ? "lookup" : "");
  const [error, setError] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const form = useRef<HTMLFormElement>(null), ready = useEarlyWords(form);
  // Asked once on arrival: a repeated look-up of a wrong code would count twice.
  const asked = useRef(false);

  const lookup = useCallback(async (value: string) => {
    const r = await request<{ request: DeviceRequest }>("GET", `/api/access/device?code=${encodeURIComponent(value)}`);
    setBusy("");
    if (r.ok && r.data) { setStep({ at: "confirm", request: r.data.request }); setError(""); }
    else setError(explain(r, "The code could not be checked."));
  }, []);

  useEffect(() => {
    if (asked.current || first.length !== 9) return;
    asked.current = true;
    void lookup(first);
  }, [first, lookup]);

  function submitCode(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (code.length !== 9) { setError("Enter the 8 characters shown in your terminal."); return; }
    setBusy("lookup"); setError("");
    void lookup(code);
  }

  async function decide(approve: boolean) {
    if (busy || step.at !== "confirm") return;
    setBusy(approve ? "approve" : "deny"); setError("");
    const r = await request("POST", "/api/access/device/decision", { user_code: step.request.userCode, approve, name: deviceName.trim() || undefined });
    setBusy("");
    if (r.ok) { setStep({ at: "done", approved: approve }); return; }
    // The code expired or was answered elsewhere while this screen was open: back to the start.
    if (r.status === 404) setStep({ at: "code" });
    setError(explain(r, "Your answer was not saved."));
  }

  if (step.at === "done") {
    return (
      <div className="stack-sm" role="status">
        <p className="section-title">{step.approved ? "Device approved" : "Request denied"}</p>
        <p className="muted">{step.approved ? "You can close this tab and return to your terminal." : "Nothing was shared. You can close this tab."}</p>
      </div>
    );
  }

  if (step.at === "confirm") {
    const rq = step.request;
    const nothing = splitPermissions(rq.scope, mine).granted.length === 0;
    return (
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void decide(true); }}>
        <div className="stack-sm">
          <p className="muted">Check that your terminal shows this code.</p>
          <p className="device-code">{rq.userCode}</p>
        </div>
        <dl className="facts">
          <dt>Program</dt><dd>{rq.clientName}</dd>
          <dt>Asked</dt><dd><RelativeTime iso={rq.createdAt} />{rq.ip ? <> from <span className="mono">{rq.ip}</span></> : null}</dd>
          {who && <><dt>Acts as</dt><dd>{who}</dd></>}
        </dl>
        <div className="stack-sm">
          <h2 className="label">It will be able to</h2>
          <PermissionList asked={rq.scope} mine={mine} role={role} />
        </div>
        <Field label="Device name (optional)" hint="How this computer is listed in Access.">
          <input className="input" name="device-name" autoComplete="off" maxLength={80} placeholder={rq.clientName}
            value={deviceName} onChange={(e) => setDeviceName(e.target.value)} />
        </Field>
        {error && <p className="error-text" role="alert"><Told text={error} /></p>}
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={Boolean(busy) || nothing}>{busy === "approve" ? "Approving" : "Approve"}</button>
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => void decide(false)}>{busy === "deny" ? "Denying" : "Deny"}</button>
        </div>
        <p className="hint">Approve only a request you started yourself, just now.</p>
      </form>
    );
  }

  return (
    <form ref={form} className="stack" method="post" onSubmit={submitCode} noValidate>
      <Field label="Code" hint="The code your terminal shows after phd login, like BCDF-GHJK." error={error ? <Told text={error} /> : undefined}>
        <input className="input input-code" name="code" autoComplete="one-time-code" autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoFocus
          maxLength={12} placeholder="BCDF-GHJK" value={code} onChange={(e) => { setCode(formatCode(e.target.value)); setError(""); }} />
      </Field>
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={Boolean(busy) || !ready}>Continue</button>
        {busy === "lookup" && <Spinner label="Checking the code" />}
      </div>
    </form>
  );
}
