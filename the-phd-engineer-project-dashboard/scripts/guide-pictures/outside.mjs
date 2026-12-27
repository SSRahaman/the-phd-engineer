/*
  Loaded into the app before it starts (app.mjs). The app that is photographed reaches nothing outside this computer: a made-up GitHub and
  a made-up Google answer in place of the real ones, and any other address fails like a cut line.

  >>> RULE: every name here is made up. `demo-work` and `demo-shop` are the two accounts of the whole documentation.
*/
const real = globalThis.fetch;
/** `days`: GitHub says that this key ends so many days from now. */
const ACCOUNTS = { "made-up-key-work": { login: "demo-work", id: 1001 }, "made-up-key-shop": { login: "demo-shop", id: 1002 }, "made-up-key-ends": { login: "demo-shop", id: 1002, days: 5 } };
const HEAD = "4f1c2b7a9d3e5f60718293a4b5c6d7e8f9012345";
const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-oauth-scopes": "" } });

function github(url, init) {
  const key = (new Headers(init?.headers).get("authorization") ?? "").replace(/^(Bearer|token) /i, "");
  const who = ACCOUNTS[key];
  if (url.pathname === "/user") {
    const reply = who ? answer(who) : answer({ message: "Bad credentials" }, 401);
    if (who?.days) reply.headers.set("github-authentication-token-expiration", new Date(Date.now() + who.days * 86_400_000).toISOString());
    return reply;
  }
  const [, owner, repo, rest = ""] = /^\/repos\/([^/]+)\/([^/]+)\/?(.*)$/.exec(url.pathname) ?? [];
  if (!owner) return answer({ message: "Not Found" }, 404);
  if (rest === "") return answer({ full_name: `${owner}/${repo}`, private: true, default_branch: "main", permissions: { pull: true, push: true } });
  if (rest === "languages") return answer({ TypeScript: 61200, CSS: 14300, HTML: 6100 });
  if (rest.startsWith("branches/")) return answer({ name: decodeURIComponent(rest.slice(9)), commit: { sha: HEAD } });
  if (rest === "pulls") {
    return answer([{ number: 12, title: "Show the opening hours", html_url: `https://github.com/${owner}/${repo}/pull/12`, state: "open", draft: false, user: { login: owner }, head: { ref: "opening-hours" }, base: { ref: "main" }, created_at: "2026-12-20T09:00:00Z" }]);
  }
  return answer({ message: "Not Found" }, 404);
}

/** Whoever signs in with Google is the guest of the whole documentation. */
const google = (url) => answer(url.pathname === "/token" ? { access_token: "made-up" } : { sub: "2001", name: "Reader", email: "reader@example.com", email_verified: true });

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (["localhost", "127.0.0.1"].includes(url.hostname)) return real(input, init);
  if (url.origin === "https://api.github.com") return github(url, input instanceof Request ? input : init);
  if (["https://oauth2.googleapis.com", "https://openidconnect.googleapis.com"].includes(url.origin)) return google(url);
  throw new TypeError(`fetch failed: the pictures are taken without the internet (${url.origin})`);
};
