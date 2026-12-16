# Next.js — Server Actions and Route Handlers are public endpoints

This page says why every Server Action and Route Handler must authenticate, authorize and validate for itself, what the framework protects and what it does not, and how to audit an application for the gaps.

## The one fact to hold on to

A Server Action looks like a function call. It is an HTTP endpoint. The data security guide says
it twice: Server Actions are reachable through a direct `POST` request, and you should treat them
as reachable that way and verify authentication and authorization inside each one.

A page-level authentication check does not extend to the Server Actions defined within it. The
page can redirect a signed-out visitor, and the action it renders is still callable by anyone who
sends the request.

## The shape of a safe action

```ts
// app/actions/invoices.ts
"use server";

import * as z from "zod";
import { updateTag } from "next/cache";
import { verifySession } from "@/app/lib/dal";
import { db } from "@/app/lib/db";

const Input = z.object({ id: z.string().min(1), note: z.string().max(500) });

export async function addNote(formData: FormData) {
  const session = await verifySession();                      // 1. who is calling
  const parsed = Input.safeParse({                            // 2. is the input what we expect
    id: formData.get("id"),
    note: formData.get("note"),
  });
  if (!parsed.success) return { error: "Check the note and try again." };

  const invoice = await db.invoice.find(parsed.data.id);      // 3. may this caller touch this row
  if (!invoice || invoice.ownerId !== session.userId) return { error: "Not found." };

  await db.invoice.addNote(invoice.id, parsed.data.note);     // 4. write
  updateTag(`invoice-${invoice.id}`);                          // 5. the caller sees their write
  return { ok: true };                                         // 6. only what the screen needs
}
```

Each numbered step is a separate defence, and each is missing somewhere in most applications:

1. **Authenticate inside the action.** Not in the page, not in a layout, not in `proxy.ts`.
2. **Validate at run time.** TypeScript types are erased. The arguments are whatever the request
   body held. Use a schema library the project already has.
3. **Check ownership, not only sign-in.** An action that takes an `id` and never asks whether the
   caller owns that record lets any signed-in user read or change any record by changing the id.
   The guide calls this out by name (insecure direct object reference).
4. **Write through the data access layer**, so the rule lives in one place.
5. **Refresh what changed.** See [`rendering-data-and-caching.md`](rendering-data-and-caching.md).
6. **Return the minimum.** A returned object is serialized to the browser. Returning the whole
   database row sends every column.

The same six steps apply to a Route Handler (`route.ts`), which nobody mistakes for private but
which gets the same shortcuts.

## What the framework does for you, and its limits

| Protection | What it does | What it does not do |
|---|---|---|
| Unguessable action IDs | Each action gets an encrypted, non-deterministic ID, recalculated between builds and cached for at most 14 days. | It is not access control. The ID is in the page that renders the form, so anyone who can load the page has it. |
| Dead code elimination | An action that nothing uses is removed from the client bundle, so no public endpoint is created for it. | An action that one page uses is public for everyone. |
| Encrypted closures | When an action is defined inside a component and closes over a variable, the value is encrypted with a key generated per build before it goes to the browser and back. | The guide still recommends not relying on encryption alone to keep sensitive values from the client. |
| Origin check | For a Server Action request the host of the `Origin` header is compared with `Host` (or `X-Forwarded-Host`). A mismatch aborts the request. | A request with no `Origin` header bypasses the comparison. It is one layer against cross-site request forgery from a browser, not authentication. |

### Behind a proxy or on several servers

- **A reverse proxy that changes the host** needs the real public origins listed, or every action
  fails the origin check. The option is under `experimental.serverActions`:

```js
// next.config.js
module.exports = {
  experimental: {
    serverActions: {
      allowedOrigins: ["my-proxy.example", "*.my-proxy.example"],
      bodySizeLimit: "2mb",
    },
  },
};
```

  `*` matches one label, `**` matches one or more, and a port must be written in full. List only
  origins you control: each entry is an origin allowed to call every action. This list applies in
  production too. `allowedDevOrigins` is a different option, for the development server.
- **`bodySizeLimit`** defaults to 1 MB and takes bytes or a string such as `'500kb'` or `'2mb'`.
  It applies to the raw request body, multipart overhead included. Raise it only as far as the
  feature needs: it is also the size of request an anonymous caller can make the server read.
- **A self-hosted application on more than one server instance** needs the same encryption key
  on all of them, because the key is otherwise generated per build. Set
  `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` to a base64 value of a valid AES key length (16, 24 or 32
  bytes), for example from `openssl rand -base64 32`, and keep it as a secret. Build output
  holds these keys, which is why the build folder must never be inside a served folder (see
  [`security-advisories.md`](security-advisories.md)).

## Keeping server data on the server

- **`server-only`.** Import it at the top of every module that reads secrets or the database. A
  Client Component that imports the module then fails the build.
- **One place reads `process.env` secrets:** the data access layer.
- **Data transfer objects.** Functions in the layer return the fields the screen needs, chosen
  by name, not the row. What is never selected cannot leak.
- **Taint APIs (experimental, `experimental.taint: true`).**
  `experimental_taintObjectReference` marks an object and `experimental_taintUniqueValue` marks a
  value such as a token, so that passing either to a Client Component throws. They are a net
  under the layer, not a replacement for it.
- **No side effects during render.** A Server Component must not sign out, write or change
  data while rendering. Mutations belong in actions.

## Audit list

Search the project for each of these and read what you find:

- [ ] Every file with `"use server"`: does each exported function authenticate, validate its
      arguments at run time, check ownership, and return only what the screen needs?
- [ ] Every `route.ts`: the same four questions, for every exported method.
- [ ] Every `"use client"` file: are its props narrow, or does a whole record cross into it?
- [ ] Every dynamic segment (`/[param]/`): the value is user input. Is it validated before it
      reaches a query?
- [ ] `proxy.ts` or `middleware.ts`: is anything protected **only** here? Does the matcher
      exclude a path that has actions on it?
- [ ] `next.config`: `experimental.serverActions.allowedOrigins` lists only your own origins,
      `bodySizeLimit` is no larger than needed, and `distDir` is not inside a served folder.
- [ ] Rate limiting on actions that are expensive or that send mail or money. The framework has
      none built in.
- [ ] Streaming Route Handlers export their own `HEAD`.

## Sources

- https://nextjs.org/docs/app/guides/data-security
- https://nextjs.org/docs/app/guides/authentication
- https://nextjs.org/docs/app/api-reference/config/next-config-js/serverActions
- https://nextjs.org/docs/app/api-reference/functions/updateTag
- https://nextjs.org/blog/december-2026-security-release
