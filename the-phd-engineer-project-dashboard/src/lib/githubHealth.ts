import "server-only";
import { createHash } from "node:crypto";
import { forgeUser } from "./forge";
import { openCredential, sameGithubAccount } from "./forgeAuth";
import { deadline, type GithubStatus } from "./githubStatus";
import { getDocStore, getStore } from "./store";
import { SETTINGS } from "./store/collections";
import type { ForgeCredentialFull } from "./store/types";

// Tie a check to the exact sealed credential. A late check for the previous key cannot
// supply the replacement's deadline, even for the same username and last four characters.
const version = (sealed: string) => createHash("sha256").update(sealed).digest("hex");
const cacheKey = (id: string) => "github-status-" + id;
type Cached = Omit<GithubStatus, "id"> & { version: string };

async function remember(status: GithubStatus, sealed: string) {
  const { id, state, expiresAt, checkedAt } = status;
  await (await getDocStore()).set(SETTINGS, cacheKey(id), { state, expiresAt, checkedAt, version: version(sealed) });
}

export async function rememberVerified(id: string, sealed: string, expiresAt?: string) {
  await remember({ id, state: "active", checkedAt: new Date().toISOString(), expiresAt: expiresAt ?? null }, sealed);
}

export async function forgetGithubStatus(id: string) {
  await (await getDocStore()).delete(SETTINGS, cacheKey(id));
}

async function check(cred: ForgeCredentialFull, force: boolean): Promise<GithubStatus> {
  const { id, tokenEnc } = cred;
  const cache = await (await getDocStore()).get<Cached>(SETTINGS, cacheKey(id));
  const prior = cache?.version === version(tokenEnc) ? cache : null;
  if (prior && !force) {
    const now = Date.now();
    const state = deadline(prior, now).state;
    const ttl = state === "unknown" ? 15 * 60_000 : 6 * 3_600_000;
    if (state === "expired" || now - Date.parse(prior.checkedAt) < ttl)
      return { id, state, expiresAt: prior.expiresAt, checkedAt: prior.checkedAt };
  }

  let state: GithubStatus["state"] = "unknown";
  let expiresAt = prior?.expiresAt ?? null;
  const auth = openCredential(cred);
  if (auth) {
    const result = await forgeUser("github", auth).catch(() => null);
    expiresAt = result?.expiresAt ?? expiresAt;
    if (result?.status === 401) state = "invalid";
    else if (result?.ok && result.accountId && result.username)
      state = sameGithubAccount(cred, result.accountId, result.username) ? "active" : "invalid";
  }
  const status: GithubStatus = { id, state, expiresAt, checkedAt: new Date().toISOString() };
  status.state = deadline(status, Date.now()).state;
  await remember(status, tokenEnc).catch(() => undefined);
  return status;
}

export async function githubStatuses(forceId?: string) {
  const store = await getStore();
  const ids = forceId ? [forceId] : (await store.listForgeCredentials()).filter(c => c.host === "github").map(c => c.id);
  const results: GithubStatus[] = [];
  for (let i = 0; i < ids.length; i += 4) {
    const part = await Promise.all(ids.slice(i, i + 4).map(async id => {
      const cred = await store.getForgeCredential(id);
      return cred?.host === "github" ? check(cred, !!forceId) : null;
    }));
    for (const item of part) if (item) results.push(item);
  }
  return results;
}
