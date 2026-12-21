import { firebaseGithubClient } from "@/lib/auth/providers";
import { GithubPopup } from "./GithubPopup";

/**
 * Ordinary sign-in uses a redirect or the Firebase GitHub popup. Rendered only for the providers the server says are on (set up, and
 * not switched off in Access → Sign-in). (The owner claim on /setup posts the setup code first —
 * see SetupForm.) `alone`: there is no password form above them, so no "or" line either.
 */
export function ProviderLinks({ next, google, github, alone = false }: { next: string; google: boolean; github: boolean; alone?: boolean }) {
  if (!google && !github) return null;
  const client = github ? firebaseGithubClient() : null;
  const q = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return (
    <>
      {!alone && <div className="or-line">or</div>}
      <div className="stack-sm">
        {google && <a className="btn btn-block" href={`/api/auth/google/start${q}`}>Continue with Google</a>}
        {client ? <GithubPopup client={client} next={next} /> : github && <a className="btn btn-block" href={`/api/auth/github/start${q}`}>Log in with GitHub</a>}
      </div>
    </>
  );
}
