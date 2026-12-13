import "server-only";
import { getObjectStore } from "@/lib/store";
import { encryptSecret, decryptSecret } from "@/lib/secret";

/*
  Per-project MariaDB super-user credentials, so a restore need not retype them each time.

  >>> RESTRICTION (secret at rest): the password is AES-256-GCM encrypted (same vault as forge
  tokens — see lib/secret.ts) BEFORE it is stored, so the object store alone never yields it.
  The username is not a secret. Stored as one small JSON blob per project in the ObjectStore,
  mirroring how prompt templates are persisted.

  >>> The decrypted password is server-only. It reaches the browser ONLY on an explicit
  `?reveal=1` read (the user pressing "show"), never in passing — and the restore runner loads
  it server-side, so "next run just works" without the secret ever crossing to the client.
*/

const KEY = (projectId: string) => `db-creds/${projectId}.json`;

export interface StoredDbCreds { user: string; hasPassword: boolean; password: string | null }

export async function getDbCreds(projectId: string): Promise<StoredDbCreds> {
  try {
    const buf = await getObjectStore().get(KEY(projectId));
    if (!buf) return { user: "root", hasPassword: false, password: null };
    const j = JSON.parse(buf.toString("utf8")) as { user?: string; passwordEnc?: string };
    const password = j.passwordEnc ? decryptSecret(j.passwordEnc) : null;
    // >>> hasPassword means a USABLE password: if the stored blob won't decrypt (key rotated,
    // forge.key lost, tampered), report no saved password so the UI asks for a fresh one — a
    // clean re-entry, not a confusing "incomplete job" 400 at run time.
    return { user: j.user || "root", hasPassword: password !== null, password };
  } catch {
    return { user: "root", hasPassword: false, password: null };
  }
}

export async function saveDbCreds(projectId: string, user: string, password: string): Promise<void> {
  const payload = { user: user.trim() || "root", passwordEnc: password ? encryptSecret(password) : "" };
  await getObjectStore().put(KEY(projectId), JSON.stringify(payload), "application/json");
}

export async function clearDbCreds(projectId: string): Promise<void> {
  await getObjectStore().delete(KEY(projectId)).catch(() => {});
}
