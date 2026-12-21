import "server-only";
import { clearCookieHeader, cookieHeader, openEnvelope, readCookie, sealEnvelope } from "./http";
import { normalizeEmail } from "./users";

const cookie = "phd_viewer";
const path = "/api/shared";
const purpose = "google-reader";
const lifetime = 8 * 3600;

// Issued only at the verified Google callback. The email is identity, never authority.
export function viewerCookie(req: Request, email: string) {
  return cookieHeader(req, cookie, sealEnvelope(purpose, { email }, lifetime), lifetime, path);
}
export function viewerEmail(req: Request) {
  return normalizeEmail(openEnvelope<{ email: string }>(purpose, readCookie(req, cookie))?.email);
}
export const clearViewer = (req: Request) => clearCookieHeader(req, cookie, path);
