"use client";
import Link from "next/link";
import { useState } from "react";
import { fmtDate } from "@/lib/fmt";
import { ConfirmButton } from "../ConfirmButton";
import { toast } from "../Toaster";
import { EmptyState } from "../ui/EmptyState";
import { RelativeTime } from "../ui/RelativeTime";
import { explain, request } from "../auth/api";
import { permissionLabel } from "../auth/permissions";
import { Section } from "./Section";
import type { AccessToken } from "./types";
import { useAccessList } from "./useAccessList";

/**
 * The computers signed in with `phd login` — each holds a device token.
 * What a device is DOING (its folders, its sessions) is the Devices page; this list is only about
 * whether it may still come in.
 */
export function DevicesTab() {
  const { data, failed, loaded, reload } = useAccessList<{ tokens: AccessToken[] }>("/api/access/tokens");
  const [failure, setFailure] = useState("");
  const devices = (data?.tokens ?? []).filter((t) => t.kind === "device");

  async function revoke(t: AccessToken) {
    const r = await request("DELETE", `/api/access/tokens/${encodeURIComponent(t.tid)}`);
    if (!r.ok && r.status !== 404) { setFailure(explain(r, `${t.name} was not revoked.`)); return; }      // 404: revoked already, as this person wanted
    setFailure("");
    toast(`Revoked ${t.name}. It has to sign in again.`, "success");
    reload();
  }

  return (
    <Section title="Devices" action={<Link href="/devices">Open Devices</Link>} what="The devices" loaded={loaded} failed={failed} failure={failure} isEmpty={devices.length === 0}
      empty={<EmptyState title="No device is signed in." body={<>Run <code className="code">phd login</code> on a computer to connect it.</>} />}>
      <ul className="list">
        {devices.map((t) => (
          <li key={t.tid} className="row">
            <span className="row-main">
              <span className="row-title">{t.name}</span>
              <span className="row-meta">
                <span>{permissionLabel(t.scopes)}</span>
                <span>Approved <RelativeTime iso={t.createdAt} /></span>
                <span>{t.lastUsedAt ? <>Last used <RelativeTime iso={t.lastUsedAt} /></> : "Never used"}</span>
                {t.expiresAt && <span>Expires {fmtDate(t.expiresAt)}</span>}
              </span>
            </span>
            <span className="row-end">
              <ConfirmButton className="btn btn-sm btn-danger" question="Revoke this device?" confirmLabel="Revoke" onConfirm={() => void revoke(t)}>Revoke</ConfirmButton>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
