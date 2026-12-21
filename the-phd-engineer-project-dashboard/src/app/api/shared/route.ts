import { fail } from "@/lib/api";
import { clearViewer, viewerEmail } from "@/lib/auth/viewer";
import { fromOurPages } from "@/lib/auth/http";
import { googleEnabled, readShared } from "@/lib/sharing";

export async function GET(req: Request) {
  const email = viewerEmail(req);
  const out = !email || !await googleEnabled() ? fail("Sign in with Google.", 401)
    : await readShared(email, new URL(req.url).searchParams);
  out.headers.set("cache-control", "private, no-store");
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set("referrer-policy", "no-referrer");
  return out;
}

export async function DELETE(req: Request) {
  if (!fromOurPages(req)) return fail("Cross-site request refused", 403);
  return new Response(null, { status: 204, headers: { "set-cookie": clearViewer(req), "cache-control": "no-store" } });
}
