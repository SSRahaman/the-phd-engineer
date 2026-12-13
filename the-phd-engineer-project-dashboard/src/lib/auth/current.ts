import "server-only";
import { headers } from "next/headers";
import { authRequired } from "../runtime";
import { localPrincipal, readPrincipal, type Principal } from "./principal";

/**
 * Who is looking at this page — for SERVER COMPONENTS (route handlers use `principalOf(req)`).
 *
 * The request proxy has already authenticated the request and attached a signed principal; this
 * only verifies and reads it. With sign-in off (a developer's own machine) it is the local owner.
 */
export async function currentPrincipal(): Promise<Principal | null> {
  if (!authRequired()) return localPrincipal();
  return readPrincipal({ headers: await headers() });
}

export interface CurrentUser { id: string | null; name: string; email: string | null; role: "owner" | "member" | null }

/** The signed-in person, in the shape the shell shows. Null when nobody is signed in. */
export async function currentUser(): Promise<CurrentUser | null> {
  const p = await currentPrincipal();
  if (!p || p.kind === "token") return null;
  return { id: p.userId, name: p.name, email: p.email, role: p.role };
}
