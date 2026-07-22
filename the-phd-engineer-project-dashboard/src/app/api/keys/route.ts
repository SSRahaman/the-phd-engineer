import { getStore } from "@/lib/store";
import { mintApiKey } from "@/lib/apiKeys";
import { json, fail, guard, readJson } from "@/lib/api";

/** List API keys (metadata only — never the key or its hash). */
export async function GET(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  return json(await (await getStore()).listApiKeys());
}

/**
 * Mint an API key. Body: { name }.
 * >>> RESTRICTION: the raw `key` is in THIS response and nowhere else, ever. The
 * UI must tell the user to copy it now — it cannot be shown again.
 */
export async function POST(req: Request) {
  const denied = await guard(req); if (denied) return denied;
  const { name } = await readJson<{ name?: string }>(req);
  if (!name) return fail("name is required (e.g. 'my laptop CLI')");
  const { raw, record } = await mintApiKey(name);
  return json({ key: raw, ...record }, 201);
}
