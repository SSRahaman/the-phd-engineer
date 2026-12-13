import { dbResetGuide } from "@/lib/system/dbReset";
import { json } from "@/lib/api";

/** How to reset a forgotten MariaDB root password on THIS machine (detected). Read-only guidance. */
export async function GET() {
  return json(await dbResetGuide());
}
