import { register } from "node:module";
import { pathToFileURL } from "node:url";

/*
  >>> WHY this exists: the app's source imports siblings the way Next.js expects
  ("./sanitize", "@/lib/x") — no file extension. Node's own ESM resolver needs one, so
  `node --test` can't load those modules directly. This hook adds the extension (and
  maps the "@/" alias) ONLY for the test runner; nothing in the app changes to suit it.
  RULE: tests bend to the source, never the other way round.

  >>> WHY "server-only" is answered here too: it is not an installed package — Next.js supplies
  it at build time as a marker that fails a CLIENT bundle which imports server code. The store
  adapters carry it. Under `node --test` there is no bundle and no client, so the marker has
  nothing to say; resolving it to an empty module is what Next itself does on the server.
*/

const SRC = pathToFileURL(new URL("../src/", import.meta.url).pathname).href;

register(
  "data:text/javascript," +
    encodeURIComponent(`
  const SRC = ${JSON.stringify(SRC)};
  export async function resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    const s = spec.startsWith("@/") ? SRC + spec.slice(2) : spec;
    try { return await next(s, ctx); }
    catch (err) {
      if (/^[./]/.test(s) || s.startsWith("file:")) {
        for (const cand of [s + ".ts", s + ".tsx", s + "/index.ts"]) {
          try { return await next(cand, ctx); } catch {}
        }
      }
      throw err;
    }
  }
`),
  import.meta.url,
);
