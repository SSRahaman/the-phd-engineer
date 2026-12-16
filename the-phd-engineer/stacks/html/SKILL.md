---
name: html
description: >-
  Covers HTML as it is written today: semantic elements and landmarks, heading order, forms that
  work (label, autocomplete, inputmode, constraint validation, error messages), native
  interactive elements (button versus link, dialog, the popover attribute, details), images and
  media (srcset and sizes, picture, lazy loading, alt text), the document head (title, meta,
  canonical, Open Graph, preload, preconnect, script loading), markup security (escaping,
  sandboxed iframes, Subresource Integrity), and WCAG 2.2 AA with ARIA only where native HTML
  cannot express it. Use whenever writing or reviewing markup in plain HTML, JSX, Vue, Svelte or
  Angular templates, Jinja, Blade or ERB, or when the user mentions accessibility, screen
  readers, keyboard use, forms, SEO tags or HTML validation, even if they do not ask for best
  practice. Native dialog, popover, invoker commands and exclusive details arrived between 2022
  and 2025, so a remembered answer is often a script the platform no longer needs.
---

# HTML — markup that works for every user before any script runs

> **Versions checked 2026-12-16.** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than 90 days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

This skill covers the markup itself: which element to use, how a page is structured for people
who navigate by headings and landmarks, forms, the native dialog, popover and disclosure
elements, images and media, the document head, and what must never be placed in markup
unescaped. It applies the same way to a plain `.html` file and to the HTML a JSX, Vue, Svelte,
Angular, Jinja, Blade or ERB template produces: the rules are about what reaches the browser.
It does not cover how the markup is styled (the `css` and `tailwindcss` skills), the scripts
that drive it (the `javascript` skill), or HTML email, which targets mail clients and was not
researched for this skill.
Visual design decisions: consult `ui-ux-pro-max`. The project's own design system, house components and tokens win over both.

**Find the project's own components before you write an element.** A project with a `Button`,
`Dialog`, `Field` or `Link` component has already decided its markup, its names and its focus
behaviour. Use that component. Write raw elements only where no house component exists, and
then follow the patterns the existing ones use.

## The mental models that prevent the expensive bugs

1. **An element is a contract, a role is only a promise.** A `button` is focusable, answers
   Enter and Space, takes part in forms and reports its state without one line of script. A
   `div role="button"` tells assistive technology it is a button and gives none of that. W3C's
   authoring guide puts it as "a role is a promise": the author who writes the role owes the
   keyboard behaviour too. Start from the element that already keeps the promise.
2. **Links go somewhere, buttons do something.** An `a` with a real `href` is for navigation.
   A `button` is for an action on the page. An `a href="#"` with a click handler is a button
   that lies about what it is.
3. **Every control needs a name a person can read and a program can find.** The name comes
   from visible text first: the `label` of a field, the text of a button or a link, the
   `legend` of a group, the `alt` of an image. `aria-label` is the last resort, for when there
   is no visible text to point at.
4. **Headings and landmarks are the page's table of contents.** People using a screen reader
   jump from heading to heading and from landmark to landmark. A skipped level or a page
   without a `main` reads to them the way a book without chapter titles reads to you.
5. **The browser already ships the hard parts.** `dialog` with `showModal()` moves focus in,
   makes the rest of the page inert and closes on Esc. `popover` puts an element in the top
   layer and closes it on an outside click. `details` is a disclosure. Constraint validation
   checks a form. A script that rebuilds any of these has to get all of it right again.
6. **The browser reads the markup before it runs anything.** It starts fetching images as soon
   as it sees them, before the page's CSS and JavaScript are parsed. What the HTML says
   (`srcset`, `sizes`, `width`, `height`, `loading`, `rel="preload"`, `defer`) decides how the
   page loads. A choice left to a script arrives too late.
7. **Markup is an output, and data placed in it must be encoded for the exact place it
   lands.** Text, an attribute value and a URL each need different treatment. A templating
   engine handles text. Every escape hatch (`dangerouslySetInnerHTML`, a `safe` filter,
   `innerHTML`) hands the job back to you.

## The rules that matter most

1. **Use the native element before ARIA, and never restate or contradict it.** `button`, `a`,
   `nav`, `main`, `dialog`, `details`, `input type="checkbox"` already carry their role. W3C's
   "ARIA in HTML" says a role that repeats the element (`button role="button"`) is not
   recommended and a role that conflicts with it (`button role="heading"`) is not allowed.
2. **Give every `button` a `type`.** Inside a form the default is `submit`. A button meant to
   open a menu submits the form instead when the `type="button"` is missing.
3. **One `main`, one `h1`, no skipped heading level.** Wrap the page in `header`, `nav`,
   `main`, `aside` and `footer` where they apply. When a page has two `nav` elements, name
   each with `aria-label`, without the word "navigation" (the screen reader adds it).
4. **Every form control has a visible `label`.** Tie it with `for` and `id`, or wrap the
   control. Group related controls in a `fieldset` with a `legend`. A placeholder is not a
   label: it disappears when the person starts typing.
5. **Tell the browser what each field is.** Set `type`, `name`, `autocomplete` and, where the
   keyboard matters, `inputmode`. Valid `autocomplete` tokens are how a page meets WCAG 1.3.5,
   and how password managers and autofill find the fields. Never block paste.
6. **Validate with the browser first, on the server always.** `required`, `type`, `pattern`,
   `min`, `max`, `minlength` and `maxlength` cost nothing. They do not replace the server
   check: a request can be sent without the form.
7. **Say each error in text, next to its field, and tie it to the field.** Link the message
   with `aria-describedby`. After a failed submit, list the errors above the form, each
   linking to its field. Colour alone is not a message.
8. **A modal is a `dialog` opened with `showModal()`.** Give it a name and a visible close
   button. Do not toggle the `open` attribute to show it and do not put `tabindex` on it. A
   menu, a tooltip or a picker that floats over the page is a `popover`. A show-and-hide block
   is `details` with a `summary`.
9. **Every `img` has `alt`, `width` and `height`.** `alt=""` marks decoration. A missing `alt`
   can make a screen reader read the file name. The two size attributes let the browser
   reserve the space before the image arrives.
10. **Lazy-load what starts off screen, never the main image.** `loading="lazy"` on images and
    iframes below the first screen. The image a visitor sees first loads normally.
11. **Start the head with `meta charset="utf-8"` and a viewport that allows zoom.** Then a
    unique `title`, `lang` on the `html` element, a `meta name="description"`, and an absolute
    `link rel="canonical"` where the page has more than one URL. Never `user-scalable=no`.
12. **Load scripts with `defer` or `type="module"`.** A plain `script` in the head stops the
    parser until it has been fetched and run.
13. **Never place data in markup unescaped.** No raw HTML from data unless it was sanitised,
    and say where. Always quote attribute values in templates. Sandbox every `iframe` that
    shows content you did not write. Add `integrity` and `crossorigin` to a script or
    stylesheet loaded from another origin.
14. **Make targets at least 24 by 24 CSS pixels, and check the date of every new feature.**
    24 is the WCAG 2.2 AA minimum; aim for 44 on the controls people use most. For features
    newer than 2023, read the status in [`references/versions.md`](references/versions.md)
    before relying on them without a fallback.

## Workflow: from a blank template to a page that passes

1. **Outline first.** Write the landmarks and the headings before any content: `header`,
   `nav`, `main` with its `h1`, the `h2` sections, `footer`. Read the headings alone. If they
   do not describe the page, fix them now.
2. **Choose the element for each interactive part.** Navigation is a link. An action is a
   button. A choice is a form control. A modal is a `dialog`. Only when no native element fits
   do you open the ARIA Authoring Practices pattern for the widget, and then you owe its whole
   keyboard model.
3. **Write the forms.** Label, type, name, autocomplete, constraints, and the place where each
   error message will appear.
4. **Add images and media.** Decide each `alt` with the decision tree in
   [`references/images-media-and-performance.md`](references/images-media-and-performance.md),
   set `width` and `height`, and choose which images are lazy.
5. **Fill the head.** Charset, viewport, title, description, canonical, icons, the stylesheet,
   deferred scripts.
6. **Walk the page with the keyboard only.** Tab through it. Every control must be reachable,
   visibly focused, operable with Enter or Space, and in an order that matches the screen.
   Open and close every dialog, popover and disclosure without the mouse.
7. **Run the checkers the project has, then read the result with judgement.** A checker finds
   a missing `alt`; it cannot tell whether the `alt` you wrote is true.

## Review checklist

- [ ] No `div` or `span` with a click handler; no `a` without a real `href` used as a button.
- [ ] Every `button` has a `type`; icon-only buttons have a text name.
- [ ] One `main` and one `h1`; heading levels do not skip; repeated landmarks are named.
- [ ] Every control has a visible label; groups have a `fieldset` and `legend`.
- [ ] Fields carry `type`, `name` and `autocomplete`; nothing blocks paste or autofill.
- [ ] Errors are text, sit by the field, are linked with `aria-describedby`, and the server
      checks the same rules.
- [ ] Modals use `dialog` and `showModal()`, have a name and a close button, and return focus.
- [ ] Every `img` has `alt`, `width` and `height`; only off-screen media is lazy.
- [ ] The head has charset, a zoom-friendly viewport, a unique title, `lang`, a description.
- [ ] Scripts are deferred or modules; third-party scripts carry `integrity`.
- [ ] No unescaped data in markup; attribute values are quoted; embedded frames are sandboxed.
- [ ] No ARIA role repeats or contradicts its element; no `aria-hidden="true"` on `body`.
- [ ] Targets are at least 24 by 24 CSS pixels; focus is visible and not covered.

## Testing

Check markup in this order, because each step finds what the one before cannot.

1. **Validate.** Run the project's HTML validator or linter if it has one. `html-validate` and
   `htmlhint` are two that exist on npm; only their versions were read for this skill, so read
   the tool's own documentation for its rules. Unclosed elements and duplicate `id` values
   break label and `aria-describedby` links silently.
2. **Automated accessibility check.** `axe-core` (and `@axe-core/playwright` in a browser
   test) reports missing names, bad roles and similar faults. Treat a clean report as the
   start, not the result.
3. **Keyboard.** The walk in step 6 of the workflow.
4. **Zoom and narrow width.** Zoom the page to 200 percent and narrow the window. Nothing may
   be cut off or need sideways scrolling to read.
5. **A screen reader, for anything with state.** A dialog, a menu, a form with errors, a live
   update. W3C's guide is direct about it: test with each browser and assistive technology
   pair you support before trusting a pattern.

Say in the log which of these you ran. If you could not open a browser, say that the page was
checked by reading and by the automated tools only.

## Reference files

- [`references/versions.md`](references/versions.md) — the standards and tool versions on the check date, when each newer HTML feature reached every browser, and how to check again.
- [`references/semantics-and-landmarks.md`](references/semantics-and-landmarks.md) — choosing elements, headings, landmarks, links versus buttons, lists and tables.
- [`references/forms-and-validation.md`](references/forms-and-validation.md) — labels, input types, `autocomplete` and `inputmode`, constraint validation, error messages.
- [`references/accessibility-wcag-22.md`](references/accessibility-wcag-22.md) — what WCAG 2.2 added, names and roles, when ARIA is right, keyboard, target size, where WCAG 3 stands.
- [`references/native-dialog-popover-details.md`](references/native-dialog-popover-details.md) — `dialog`, `popover`, invoker commands, `details`, `inert`, and which to pick.
- [`references/images-media-and-performance.md`](references/images-media-and-performance.md) — `alt` text, responsive images, `picture`, lazy loading, video and iframes.
- [`references/head-meta-and-seo.md`](references/head-meta-and-seo.md) — the head in order, title and description, canonical, Open Graph, resource hints, script loading.
- [`references/security-in-markup.md`](references/security-in-markup.md) — output encoding, raw HTML, links to other sites, iframes, Subresource Integrity, nonces.

## Scope note

This skill stops at the markup. The server headers that go with it (Content Security Policy,
caching, redirects) belong to the framework or back-end skill for the project; the pages here
only say which attributes those headers rely on. Component libraries have their own rules for
names and focus, and the library's documentation wins over this skill for its components. HTML
email is out of scope: mail clients support a smaller and older set of features, and nothing
about them was read for this skill.
