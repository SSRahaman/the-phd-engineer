import { currentUser } from "@/lib/auth/current";
import { PageRefresh } from "./PageRefresh";

/**
 * Keeps a SERVER-rendered page current: it is read again when the person comes back to it and, with live
 * updates on, when the feed reports a change in one of `areas` (optionally for one project). Renders nothing.
 * When it is read, and when not, is in PageRefresh.tsx.
 *
 * >>> WHY this half runs on the server: a page that is read again comes without the frame around it
 * (app/layout.tsx), and the frame says who is signed in. So each answer brings that along. Without it the
 * sidebar kept an old name until a reload, and named the wrong person after another one had signed in (#card1434).
 */
export async function LiveRefresh(props: { areas: readonly string[]; projectId?: string | null }) {
  return <PageRefresh {...props} user={await currentUser()} />;
}
