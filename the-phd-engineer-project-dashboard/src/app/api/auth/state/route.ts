import { json } from "@/lib/api";
import { authRequired } from "@/lib/runtime";
import { authenticateRequest } from "@/lib/auth/authenticate";
import { providerConfigured } from "@/lib/auth/providers";
import { setupCodeRequired } from "@/lib/auth/signIn";
import { isClaimed } from "@/lib/auth/users";

/**
 * What the sign-in pages need to decide what to show — and nothing about the workspace itself.
 * Public: it is asked before anyone is signed in.
 */
export async function GET(req: Request) {
  const required = authRequired();
  if (!required) {
    return json({ authRequired: false, claimed: true, setupCodeRequired: false, providers: { password: false, google: false, github: false }, user: null });
  }
  const auth = await authenticateRequest(req);
  const p = auth?.principal;
  return json({
    authRequired: true,
    claimed: await isClaimed(),
    setupCodeRequired: setupCodeRequired(),
    providers: { password: true, google: providerConfigured("google"), github: providerConfigured("github") },
    user: p && p.kind === "user" && p.userId ? { id: p.userId, name: p.name, email: p.email, role: p.role } : null,
  });
}
