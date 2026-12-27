"use client";
import { useEffect } from "react";
import { normalizeRepoUrl } from "@/lib/repoUrl";
import { GithubPopup, type GithubClient } from "./auth/GithubPopup";
import { toast } from "./Toaster";
import { Dropdown } from "./Dropdown";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { useFetched } from "./ui/useFetched";

export interface Account { id: string; host: string; label: string; username: string | null; apiOrigin: string | null; tokenTail: string }
export interface Accounts { githubClient?: GithubClient; credentials: Account[]; env: Record<string, boolean> }
export const ACCOUNTS = "/api/settings/forge";
export const nameOf = (a: Account) => a.label + (a.username ? " · @" + a.username : "") + " · " + a.tokenTail;
export const bareUrl = (url: string) => url.replace(/^https?:\/\//, "");

/** Where this repository lives, and the server that an account has to be saved for. `origin` null: no account can be used on it. */
function placeOf(repo: string) {
  const { host, webUrl } = normalizeRepoUrl(repo);
  const github = host === "github" && /^https:\/\/(?:(?:www|ssh)\.)?github\.com\//i.test(webUrl ?? "");
  return { host, webUrl, github, origin: github ? "https://api.github.com" : host === "gitlab" && webUrl ? new URL(webUrl).origin : null };
}
/** Can a saved account be used on this repository at all? */
export const takesAccount = (repo: string): boolean => placeOf(repo).origin !== null;
/** The saved accounts that can be used on this repository. */
export function accountsFor(repo: string, accounts: Account[]): Account[] {
  const { host, origin } = placeOf(repo);
  return accounts.filter(c => c.host === host && !!origin && c.apiOrigin === origin);
}

/**
 * Saves the choice of an account for the repository that was shown when it was made (`PUT .../git/account`, #card1611).
 * `forgeCredentialId` null takes the account away. Answers what went wrong, in words, or null.
 */
export async function saveAccount(projectId: string, choice: { app: string | null; repoUrl: string | null; forgeCredentialId: string | null }): Promise<string | null> {
  const res = await fetch(`/api/projects/${projectId}/git/account`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(choice) }).catch(() => null);
  if (res?.ok) return null;
  const why = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : null;
  return why || "The account was not changed. Check the connection and try again.";
}

/** The account with this id in words. "" is a project without one. */
export function AccountName({ id }: { id: string }) {
  const { data, failed } = useFetched<Accounts>(id ? ACCOUNTS : null);
  if (failed && !data) return <LoadFailed what="The account" line {...failed} />;
  const account = data?.credentials.find(a => a.id === id);
  return <p>{!id ? "No account." : !data ? "Loading the account…" : account ? nameOf(account) : "An account that is not saved here any more."}</p>;
}

/** Fetch on demand, then refresh if the owner connects a new account in another tab. */
export function RepositoryAccount({ repo, value, onChange }: { repo: string; value: string; onChange: (id: string) => void }) {
  const { host, webUrl, github, origin } = placeOf(repo);
  const { data, failed, reload } = useFetched<Accounts>(origin || value ? ACCOUNTS : null);
  useEffect(() => {
    if (!origin) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [origin, reload]);

  if (!origin && !value) return null;
  if (!data) return failed ? <LoadFailed what="The accounts" line {...failed} /> : <p className="hint" role="status">Loading accounts…</p>;
  const accounts = accountsFor(repo, data.credentials);
  const provider = github ? "GitHub" : host === "gitlab" ? "GitLab" : "Git";
  const selected = accounts.find(c => c.id === value);
  return (
    <div className="repository-account">
      {failed && <LoadFailed what="The accounts" line {...failed} />}
      <Field label={provider + " account"} hint={<>
        {value && !selected ? "Choose an account for this repository or clear the selection." :
         selected ? "Use this account for pull requests on " + webUrl + "." :
         accounts.length ? "Pick a saved account for pull requests on this project." : "Connect an account to manage pull requests."}
        {" "}<a className="link" href="/settings?tab=git" target="_blank" rel="noreferrer">Manage accounts in a new tab</a>
      </>}>
        <Dropdown value={value} onChange={onChange} width="100%" options={[
          { value: "", label: host && data.env[host] ? "Use server default" : "No account" },
          ...(value && !selected ? [{ value, label: "Account unavailable for this repository" }] : []),
          ...accounts.map(c => ({ value: c.id, label: nameOf(c) })),
        ]} />
      </Field>
      {github && webUrl && data.githubClient && /^https:\/\/[^/]+\/[\w-]+\/[\w.-]+$/.test(webUrl) &&
        <GithubPopup key={webUrl} repo={webUrl} client={data.githubClient} onConnected={account => {
          reload();
          onChange(account.id);
          toast("Connected @" + account.username + ". Save this project to use the account.", "success");
        }} />}
    </div>
  );
}
