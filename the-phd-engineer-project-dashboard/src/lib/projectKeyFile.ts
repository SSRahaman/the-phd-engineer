import "server-only";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getStore } from "./store";
import { mintApiKey, hash } from "./apiKeys";
import { loadConfig } from "./config";

/*
  Per-project API key file — `tpe-api-key.json` written INTO the project folder so the AI
  (CLI / MCP) picks up the right key for the right project with nobody pasting it.

  >>> RESTRICTION (this is how keys reach GitHub): a live credential is being written into a
  repo folder. So we ALWAYS add `tpe-api-key.json` to that folder's `.gitignore` FIRST, and
  if we cannot, we do NOT write the key at all — a committed key is worse than no key file.

  >>> RULE: revocation must be REAL. Replacing the file mints a fresh key and REVOKES the
  previous one (looked up by hashing the old file's key), so a copied key stops working.
*/

const FILE = "tpe-api-key.json";

/** The dashboard origin the key file points back to. */
function baseUrl(): string {
  return `http://127.0.0.1:${loadConfig().app.port}`;
}

/** Ensure `.gitignore` in `dir` ignores `entry`. Throws if it can't be written. */
async function ensureGitignored(dir: string, entry: string): Promise<void> {
  const path = join(dir, ".gitignore");
  let content = "";
  try { content = await readFile(path, "utf8"); } catch { /* absent — we'll create it */ }
  const has = content.split(/\r?\n/).some((l) => { const t = l.trim(); return t === entry || t === "/" + entry; });
  if (has) return;
  const prefix = content && !content.endsWith("\n") ? content + "\n" : content;
  await writeFile(path, `${prefix}${entry}\n`, "utf8");
}

/**
 * Mint a key for the project and write `tpe-api-key.json` into its folder (git-ignored).
 * Revokes any key recorded in a pre-existing file. Never throws — returns a warning the
 * caller can surface, because the project itself is already created by this point.
 */
export async function writeProjectKeyFile(rootPath: string, projectName: string): Promise<{ ok: boolean; url?: string; warning?: string }> {
  const filePath = join(rootPath, FILE);

  // 1) git-ignore the key file BEFORE it exists. If we can't, refuse to write the key.
  try {
    await ensureGitignored(rootPath, FILE);
  } catch (e) {
    return { ok: false, warning: `Couldn't update .gitignore (${(e as Error).message}) — skipped writing ${FILE} so a live key can't be committed.` };
  }

  // 2) revoke the previous key, if this folder already had one.
  try {
    const prev = JSON.parse(await readFile(filePath, "utf8")) as { api_key?: string };
    if (prev.api_key) {
      const found = await (await getStore()).findApiKeyByHash(hash(prev.api_key));
      if (found) await (await getStore()).revokeApiKey(found.id);
    }
  } catch { /* no prior file, or unreadable — nothing to revoke */ }

  // 3) mint fresh + write.
  try {
    const { raw } = await mintApiKey(`project: ${projectName}`);
    const url = baseUrl();
    await writeFile(filePath, JSON.stringify({ api_key: raw, url }, null, 2) + "\n", "utf8");
    return { ok: true, url };
  } catch (e) {
    return { ok: false, warning: `Couldn't write ${FILE} (${(e as Error).message}).` };
  }
}
