"use client";
import { GuestLinks } from "../ShareAccess";
import { useState } from "react";
import { PageHeader } from "../ui/PageHeader";
import { Tabs, type TabItem } from "../ui/Tabs";
import { AppsTab } from "./AppsTab";
import { AuditTab } from "./AuditTab";
import { DevicesTab } from "./DevicesTab";
import { PasswordTab } from "./PasswordTab";
import { PeopleTab } from "./PeopleTab";
import { SessionsTab } from "./SessionsTab";
import { SignInTab } from "./SignInTab";
import { TokensTab } from "./TokensTab";

export interface AccessProps {
  /** sign-in is on (hosted, or local with PHD_AUTH=required) */
  required: boolean;
  /** the viewer holds the admin permission (an owner; or the open local dashboard) */
  canAdmin: boolean;
  me: { id: string | null; email: string | null };
  initialTab: string;
  minPassword: number;
  providers: boolean;
}

/**
 * Access — who and what may reach this workspace.
 *
 * >>> Only the tabs this viewer can use are offered: People, Sign-in and Audit need an owner, and an open
 * local dashboard has no accounts, so it has no sessions, people or password — but it still has
 * tokens, devices and connected apps (they belong to "the workspace" there).
 * >>> The selected tab is in the URL (`?tab=`), and the server passes the URL's tab in, so a
 * reload or a shared link paints the right tab first.
 */
export function AccessView({ required, canAdmin, me, initialTab, minPassword, providers }: AccessProps) {
  const tabs: TabItem[] = [
    { id: "tokens", label: "Tokens" },
    { id: "devices", label: "Devices" },
    { id: "apps", label: "Connected apps" },
    ...(required ? [{ id: "sessions", label: "Browser sessions" }] : []),
    ...(required && canAdmin ? [{ id: "people", label: "People" }, { id: "guest", label: "Guest Portal" }, { id: "sign-in", label: "Sign-in" }] : []),
    ...(required ? [{ id: "password", label: "Password" }] : []),
    ...(required && canAdmin ? [{ id: "audit", label: "Audit" }] : []),
  ];
  const [chosen, setChosen] = useState(initialTab);
  const tab = tabs.some((t) => t.id === chosen) ? chosen : "tokens";

  return (
    <div className="page">
      <PageHeader title="Access">
        <Tabs tabs={tabs} value={tab} onChange={setChosen} param="tab" idBase="access" label="Access sections" />
      </PageHeader>
      <div className="stack">
        {!required && (
          <p className="notice">
            This dashboard is open on this machine, with no sign-in; start it with <code className="code">PHD_AUTH=required</code> to turn sign-in on.
          </p>
        )}
        <div role="tabpanel" id={`access-panel-${tab}`} aria-labelledby={`access-tab-${tab}`}>
          {tab === "tokens" && <TokensTab canAdmin={canAdmin} />}
          {tab === "devices" && <DevicesTab />}
          {tab === "apps" && <AppsTab />}
          {tab === "sessions" && <SessionsTab />}
          {tab === "people" && <PeopleTab meId={me.id} />}
          {tab === "guest" && <GuestLinks />}
          {tab === "sign-in" && <SignInTab />}
          {tab === "password" && <PasswordTab email={me.email} minPassword={minPassword} providers={providers} />}
          {tab === "audit" && <AuditTab />}
        </div>
      </div>
    </div>
  );
}
