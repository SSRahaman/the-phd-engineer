import "server-only";
import { headers } from "next/headers";
import { hasScope, readPrincipal } from "@/lib/auth/principal";
import { authRequired } from "@/lib/runtime";

export async function canAssignAccounts() {
  const h = await headers();
  if (!authRequired() && !h.has("authorization")) return true;
  return hasScope(readPrincipal({ headers: h }), "admin");
}
