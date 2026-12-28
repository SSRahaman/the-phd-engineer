import { oauthJson, preflight, readParams } from "@/lib/auth/oauthHttp";
import { revokePresented } from "@/lib/auth/oauthServer";

/** RFC 7009: always 200 — telling a caller whether a token existed would be an oracle. */
export const OPTIONS = preflight;

export async function POST(req: Request) {
  const { token } = await readParams(req) ?? {};
  if (token) await revokePresented(token).catch(() => {});
  return oauthJson({});
}
