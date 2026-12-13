import { fail, json, person } from "@/lib/api";
import { endSessionBySid } from "@/lib/auth/sessions";

/** Sign one of your browsers out. */
export async function DELETE(req: Request, ctx: { params: Promise<{ sid: string }> }) {
  const p = await person(req);
  if (p instanceof Response) return p;
  const { sid } = await ctx.params;
  if (!p.userId || !(await endSessionBySid(p.userId, sid))) return fail("no such session", 404);
  return json({ ok: true });
}
