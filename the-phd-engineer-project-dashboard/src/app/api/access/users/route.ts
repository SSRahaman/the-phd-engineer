import { json, person } from "@/lib/api";
import { listUsers, publicUser } from "@/lib/auth/users";

/** Everyone who can sign in (admin). */
export async function GET(req: Request) {
  const p = await person(req, "admin");
  if (p instanceof Response) return p;
  return json({ users: (await listUsers()).map(publicUser), me: p.userId });
}
