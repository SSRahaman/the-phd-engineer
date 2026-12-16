# HTML — security in the markup

This page covers the part of web security that is decided in templates and markup: how untrusted text reaches a page safely, what raw-HTML switches cost, and how to write links, frames and third-party scripts so they cannot be turned against the reader.

> Read on 2026-12-16: MDN's pages on cross-site scripting (XSS), `Element.setHTML()`,
> Subresource Integrity, `iframe`, `a`, `rel` and `script`. Long-standing practice that was
> not re-read on that date is marked where it appears: allow-listing URL schemes, escaping
> JSON inside a `script` element, and keeping secrets out of markup. Response headers (the
> Content Security Policy itself, framing rules, cookies) and CSRF tokens are set by the
> server and belong to this package's back-end skills.

## The one idea

Text that came from a person, a database, a URL or another service is **data**. It becomes
part of the page only through something that encodes it for the exact place it lands. Every
cross-site scripting bug is a place where data was treated as markup.

## Let the template engine encode, and know where it cannot

A well-regarded template engine encodes by default: Django templates and JSX both turn a
less-than sign in a value into harmless text. Use that, and do not build HTML by joining
strings. Check that the project's engine has encoding switched on; some leave it off until
configured.

Encoding is specific to the context. MDN's XSS page separates them:

| Where the value lands | Safe? | What to do |
|---|---|---|
| Between tags: `<p>{{ name }}</p>` | Yes, with default encoding | Nothing more |
| Inside a **quoted** attribute: `title="{{ name }}"` | Yes, with default encoding | Always write the quotes |
| Inside an unquoted attribute: `class={{ name }}` | **No** | Quote it. A space in the value starts a new attribute |
| In `href` or `src` | Only if the URL's scheme is checked | Allow `http:` and `https:` (and `mailto:` where wanted); reject the rest, `javascript:` above all (long-standing, not re-read) |
| Inside an event-handler attribute: `onclick="…{{ x }}…"` | **No** | Do not write inline handlers. Attach the listener in script and pass data through `data-*` attributes |
| Inside `<script>` or `<style>` | **No** | Never interpolate there. Pass data as a JSON data block or `data-*` attributes |
| As an `iframe`'s `src` or `srcdoc` | **No** | Fixed values or a strict allow-list |

```html
<!-- Wrong: unquoted. A value of  x onmouseover=alert(1)  adds an attribute -->
<div class={{ theme }}>

<!-- Right -->
<div class="{{ theme }}">
```

## Raw-HTML switches

Every framework has a switch that turns encoding off. MDN names Django's `safe` filter and
React's `dangerouslySetInnerHTML`; Vue's `v-html` and Svelte's `{@html}` are the same kind of
switch (those two are not named on the MDN page). Using one makes you responsible for what
goes through it.

- **Search the project for its switch before you review anything else.** Each use needs a
  stated reason and a named sanitiser, or a source that is not user data.
- **The DOM has the same switches**: `innerHTML`, `outerHTML`, `insertAdjacentHTML` and
  `document.write` parse a string as markup. To show text, set `textContent`.
- `eval`, and `setTimeout` or `setInterval` with a string argument, run a string as code. No
  markup task needs them.

## When HTML from users must be shown

A rich-text comment or a rendered Markdown document is HTML you did not write.

1. **Sanitise with a maintained library, at the point of insertion.** MDN's example of a
   reputable one is DOMPurify. Use the sanitiser the project already has; adding one is a new
   dependency and the owner's decision. Never write the filter yourself with regular
   expressions.
2. **`setHTML()` is the platform's own answer**, and MDN recommends it over `innerHTML` for
   untrusted HTML where it exists: it parses, sanitises and inserts in one call, and always
   removes `script` elements and event-handler attributes whatever the configuration says.
   **On the check date MDN marked it "Limited availability", not Baseline.** Feature-detect and
   keep the library path:

   ```js
   if ("Sanitizer" in window) {
     target.setHTML(untrustedHtml);
   } else {
     target.innerHTML = sanitize(untrustedHtml); // the project's sanitiser
   }
   ```
3. **Trusted Types is not a sanitiser.** It is a browser mechanism that refuses a string at a
   dangerous sink unless it passed through a policy. It proves a sanitiser was called; it does
   not clean anything.

## Write markup a strict Content Security Policy can allow

A Content Security Policy is the backup for when encoding fails. The server sends it; the
markup has to be compatible with it. MDN's description of a strict policy: scripts run only
with a matching **nonce** or **hash**, and inline event handlers, `javascript:` URLs and
`eval` are refused.

- **No inline event handlers** (`onclick="…"`), and no `href="javascript:…"`. They break under
  a strict policy, and they are an unsafe context anyway.
- **A nonce is made by the server, fresh and unguessable for every response.** The template
  only prints the value it is handed:

  ```html
  <script nonce="{{ csp_nonce }}" src="/assets/app.js" defer></script>
  ```

  A nonce typed into a static file, or cached with the page, protects nothing.
- Keep script out of markup: one inline `script` fewer is one nonce or hash fewer.

## Data for scripts: the JSON data block

A `script` element with a type the browser does not run, such as `application/json`, is a
data block. It is the safe way to hand server data to a script:

```html
<script type="application/json" id="page-data">{{ page_data_json }}</script>
<script type="module">
  const data = JSON.parse(document.getElementById("page-data").textContent);
</script>
```

The browser does not run the block, but the HTML parser still ends it at the first closing
`script` tag, even one inside a JSON string. So the JSON has to be written with every
less-than sign replaced by its JSON Unicode escape (a backslash, the letter u, then `003c`),
which `JSON.parse` turns back. Use the framework's helper for this rather than your own
replace; Django's `json_script` filter is one. (Long-standing practice, not re-read.)

## Links to other sites

| Attribute | What it does |
|---|---|
| `target="_blank"` | Opens a new tab. MDN: newer browsers treat it as if `rel="noopener"` were set |
| `rel="noopener"` | The new page gets no handle on the page that opened it. Write it with `target="_blank"` for older browsers |
| `rel="noreferrer"` | Sends no `Referer` header, and also acts as `noopener` |
| `rel="nofollow"` | Tells search engines you do not vouch for the target. Use on links users submit |
| `referrerpolicy` | Per-link referrer rule. The default is `strict-origin-when-cross-origin`: other sites get the origin only, never the path |

- **A URL a user supplied needs its scheme checked before it goes in `href`.** Encoding does
  not make `javascript:` safe (long-standing, not re-read).
- If a page's URL carries anything private, such as a reset token in the path, put
  `rel="noreferrer"` on its outbound links and keep third-party resources off that page.
- `rel="ugc"` and `rel="sponsored"` are search-engine values that were not on the MDN page
  read; look them up before use.
- `download` only forces a download for same-origin, `blob:` and `data:` URLs.

## Frames

```html
<iframe src="https://widgets.example.net/poll/42" title="Reader poll"
        sandbox="allow-scripts allow-forms" loading="lazy"
        width="480" height="320"></iframe>
```

- **Start from `sandbox` with no value, which applies every restriction, and add tokens one
  at a time** as the content proves it needs them: `allow-scripts`, `allow-forms`,
  `allow-popups`, `allow-modals`, `allow-downloads`, `allow-same-origin`,
  `allow-top-navigation`.
- **Never give `allow-scripts` and `allow-same-origin` together to content from your own
  origin.** MDN's warning: the framed page can then remove its own sandbox.
- **`allow` is the frame's Permissions Policy**: which features (camera, microphone,
  geolocation, fullscreen) the framed page may ask for, on top of what the server's header
  allows. Leave it off unless the embed needs a feature, then grant that feature by name.
- **`title`** names the frame for assistive technology.
- `srcdoc` holds a whole document in an attribute and overrides `src`. Its content is HTML
  inside an attribute, so user data in it would need encoding for both layers. Avoid it for
  anything that includes user data.
- Whether *your* page may be framed by others is set by a response header, not by markup.

## Third-party scripts and styles: Subresource Integrity

A file loaded from another origin runs with your page's full rights. `integrity` pins it to
the exact bytes you reviewed:

```html
<script src="https://cdn.example.com/lib/4.2.1/lib.min.js"
        integrity="sha384-REPLACE_WITH_THE_HASH_YOU_COMPUTED"
        crossorigin="anonymous" defer></script>
```

- Works on `script` and on `link` with `rel="stylesheet"`, `rel="preload"` or
  `rel="modulepreload"`. On a `script` it needs `src`.
- The value is `sha256-`, `sha384-` or `sha512-` followed by the base64 digest. Several
  values may be listed, separated by spaces.
- **A cross-origin file also needs `crossorigin`** and the other server's CORS headers, or the
  check cannot run and the file is refused.
- **On a mismatch the browser does not load the file.** So the URL must name an exact version:
  a "latest" URL will break the page the day the file changes, which is the protection working.
- Compute it from the file you reviewed, not from a hash printed on a web page:

  ```sh
  cat lib.min.js | openssl dgst -sha384 -binary | openssl base64 -A
  ```
- An `Integrity-Policy` response header exists to require integrity on scripts site-wide;
  that is the server's side.
- Better still, serve the file from your own origin through the project's build, where the
  lockfile pins it.

## Nothing secret in markup

Everything sent to the browser can be read by the person using it: hidden inputs, `data-*`
attributes, HTML comments, JSON data blocks, and the source of every script. Keys, internal
URLs, other users' data and "is admin" flags that the server then trusts do not belong
there. A `hidden` input or `disabled` attribute is presentation, never access control; the
server checks again. (Long-standing practice, not re-read.)

## Review checklist

- [ ] No HTML built by joining strings; values go through the template engine.
- [ ] Every attribute value is quoted.
- [ ] Each raw-HTML switch and each `innerHTML` has a named sanitiser or a non-user source.
- [ ] No inline event handlers, no `javascript:` URLs, no interpolation inside `script` or `style`.
- [ ] User-supplied URLs are scheme-checked before reaching `href` or `src`.
- [ ] Server data reaches scripts through an escaped JSON data block or `data-*` attributes.
- [ ] Every third-party `iframe` has `sandbox` and a `title`, and `allow` only for a feature it needs.
- [ ] Every cross-origin script or stylesheet has `integrity`, `crossorigin` and a versioned URL.
- [ ] Nothing secret, and nothing the server trusts, is in the markup.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/XSS
- https://developer.mozilla.org/en-US/docs/Web/API/Element/setHTML
- https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Subresource_Integrity
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/rel
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script
