# HTML — forms, input types and validation

This page explains how to label and describe form controls, which `type`, `autocomplete` and `inputmode` to set, how the browser's own validation works, and how to report errors so that everyone can fix them.

> Read on 2026-12-16: MDN's constraint validation guide, its `autocomplete`, `inputmode` and
> `button` pages and "Text labels and names", and W3C's forms tutorial page on user
> notifications (last updated in June 2022). MDN's `input` page itself was not read, so the
> table of input types below is long-standing behaviour.

## Labels

Every control has a `label`, and the label is visible. MDN's two forms:

```html
<!-- Tied by for and id -->
<label for="email">Email address</label>
<input id="email" name="email" type="email" autocomplete="email" required />

<!-- Wrapping the control -->
<label>
  <input type="checkbox" name="terms" required />
  I agree to the terms and conditions
</label>
```

- **A placeholder is not a label.** MDN: do not rely on placeholder text, "because it
  disappears as soon as the user starts typing". Use it for an example of the format at most.
- **Group related controls** in a `fieldset` with a `legend`: a set of radio buttons, the
  parts of an address, the parts of a date. The legend lets a person learn the purpose of the
  group without visiting each control.
- **Extra instructions** (a format, a length) go in an element tied to the control with
  `aria-describedby`, so they are read with the field, not lost above it.

```html
<fieldset>
  <legend>Delivery speed</legend>
  <label><input type="radio" name="speed" value="standard" checked /> Standard</label>
  <label><input type="radio" name="speed" value="express" /> Express</label>
</fieldset>

<label for="pw">New password</label>
<input id="pw" name="password" type="password" autocomplete="new-password"
       minlength="12" required aria-describedby="pw-hint" />
<p id="pw-hint">At least 12 characters.</p>
```

## The right type

The `type` decides the keyboard on a phone, the built-in validation and the control the
browser draws. This table is long-standing behaviour, not re-read on the check date.

| Data | Markup |
|---|---|
| Email address | `type="email"` |
| Phone number | `type="tel"` |
| Web address | `type="url"` |
| Password | `type="password"` |
| Search text | `type="search"` |
| A quantity that goes up and down | `type="number"` with `min`, `max`, `step` |
| A number that is really an identifier (card number, postal code, one-time code) | `type="text"` with `inputmode="numeric"` |
| Date | `type="date"` |
| One of a few options | radio buttons, or `select` for a long list |
| Yes or no | `type="checkbox"` |

`type="number"` is for quantities. On an identifier it brings a spinner and can alter the
value, which is why a code or a card number is a text field with a numeric keyboard.

## `inputmode`: the keyboard hint

`inputmode` is widely available (since December 2021, per its MDN banner). It only chooses the
virtual keyboard. MDN is explicit that it "doesn't cause any validity requirements to be
enforced": for that, choose the right `type`.

| Value | Keyboard |
|---|---|
| `none` | No virtual keyboard; the page provides its own |
| `text` | The standard keyboard (default) |
| `decimal` | Digits and the locale's decimal separator |
| `numeric` | Digits 0 to 9 |
| `tel` | A telephone keypad with `*` and `#` |
| `search` | A keyboard whose Enter key may read "Search" |
| `email` | A keyboard with `@` |
| `url` | A keyboard with `/` |

Where a matching `type` exists (`tel`, `email`, `url`, `search`), MDN says to use the type.

## `autocomplete`: say what the field is

`autocomplete` works on `input`, `textarea`, `select` and `form`. A valid token lets the
browser and password managers fill the field, and MDN notes it is also how a page satisfies
WCAG success criterion 1.3.5, Identify Input Purpose (level AA).

| Field | Token |
|---|---|
| Full name, first name, last name | `name`, `given-name`, `family-name` |
| Email | `email` |
| Account name | `username` |
| Password at sign-in | `current-password` |
| Password being set or confirmed | `new-password` |
| Code sent by text message or app | `one-time-code` |
| Company | `organization` |
| Street address (one multi-line field) | `street-address` |
| Street address (separate lines) | `address-line1`, `address-line2` |
| City | `address-level2` |
| State or province | `address-level1` |
| Postal code | `postal-code` |
| Country code, country name | `country`, `country-name` |
| Phone with country code | `tel` |
| Name on card, card number, expiry, security code | `cc-name`, `cc-number`, `cc-exp`, `cc-csc` |
| Date of birth | `bday` |

Tokens combine in a fixed order: an optional `section-` name, then `shipping` or `billing`,
then an optional `home`, `work` or `mobile`, then the detail token.

```html
<input name="ship-postal" autocomplete="shipping postal-code" />
<input name="bill-postal" autocomplete="billing postal-code" />
<input name="work-phone" type="tel" autocomplete="work tel" />
```

A sign-in form that password managers handle well:

```html
<form method="post" action="/session">
  <label for="user">Email</label>
  <input id="user" name="username" type="email" autocomplete="username" required />
  <label for="pass">Password</label>
  <input id="pass" name="password" type="password" autocomplete="current-password" required />
  <button type="submit">Sign in</button>
</form>
```

- MDN lists what browsers "might require" before they autofill: a `name` or `id` on the
  field, a `form` ancestor, and a submit button. Give every form all three.
- **`autocomplete="off"` is not a security control.** MDN: most browsers will still offer to
  save and fill sign-in fields. Use `off` only where filling makes no sense, not across a
  whole form.
- **Do not block paste or disable autofill on sign-in fields.** WCAG 2.2 added 3.3.8,
  Accessible Authentication: do not make people solve, recall or transcribe something to log
  in. The criterion's own explanation page was not read for this skill; the practical reading
  is that a password manager must be able to fill the form and a code must be pasteable.
- WCAG 2.2 also added 3.3.7, Redundant Entry: do not ask for the same information twice in
  one session. Offer "same as shipping address" instead of a second blank address.

## Constraint validation

The browser checks these attributes without script. Each sets a flag on the control's
`validity` object.

| Attribute | Rule | Flag when broken |
|---|---|---|
| `required` | There must be a value | `valueMissing` |
| `type="email"`, `type="url"` | The value must be a valid address | `typeMismatch` |
| `pattern` | The value must match the regular expression | `patternMismatch` |
| `min`, `max` | The value must be in range | `rangeUnderflow`, `rangeOverflow` |
| `step` | The value must be `min` plus a whole multiple of the step | `stepMismatch` |
| `minlength`, `maxlength` | The length must be in range | `tooShort`, `tooLong` |

How it runs, per MDN's guide:

- Validation runs when the form is submitted, and when script calls `checkValidity()` (returns
  true or false) or `reportValidity()` (also shows the message) on a control or the form.
- `novalidate` on the `form` turns the browser's check on submit off. `formnovalidate` on a
  submit button does the same for that button (a "save draft" button, for example).
- Calling `form.submit()` from script does **not** validate. To submit with validation from
  script, click a submit button (`button.click()`); `form.requestSubmit()` exists for the same
  purpose but was not on the page read.
- `minlength` and `maxlength` are checked only on values the person typed, not on values set
  by script.

A rule the attributes cannot express goes through `setCustomValidity()`. An empty string means
valid, and you must set it back to empty when the value becomes valid, or the field stays
invalid for ever:

```js
const confirm = document.querySelector("#confirm");
const password = document.querySelector("#pw");

function check() {
  confirm.setCustomValidity(
    confirm.value === password.value ? "" : "The two passwords do not match.",
  );
}
password.addEventListener("input", check);
confirm.addEventListener("input", check);
```

**Client validation is a convenience, never the check.** MDN: constraint validation "doesn't
remove the need for validation on the server side". Anyone can change the HTML in developer
tools or send the request by hand. The server applies the same rules again.

For styling, `:valid`, `:invalid`, `:required` and `:optional` are on the page read.
`:user-invalid`, which waits until the person has interacted with the field, is in web.dev's
Baseline 2023 list, which this package's `css` skill records.

## Reporting errors

The browser's own bubbles are a start, and many projects replace them with their own messages
for consistency. When you do, W3C's forms tutorial gives the pattern:

1. **Say the result in the page's main heading, the page title, or both** after a submit that
   reloads the page ("3 errors — Checkout"). The title is what a screen reader user hears as
   soon as the page loads.
2. **List the errors above the form**, each one a link to its field. Give the list container
   `role="alert"` so it is announced when it appears.
3. **Repeat each message next to its field**, tied to the field with `aria-describedby`. The
   tutorial lists `aria-invalid` as the technique for marking the field itself.
4. **Write messages that say what is wrong and how to fix it**, and repeat the format: "Enter
   the date as day/month/year, for example 17/09/2026", not "Invalid input".
5. **Confirm success too.** A person who cannot see the page change needs to be told the form
   went through.

```html
<div role="alert">
  <h2>There are 2 problems with your details</h2>
  <ul>
    <li><a href="#email">Email: enter an address like name@example.com</a></li>
    <li><a href="#pw">Password: use at least 12 characters</a></li>
  </ul>
</div>

<label for="email">Email address</label>
<input id="email" name="email" type="email" autocomplete="email" required
       aria-invalid="true" aria-describedby="email-error" />
<p id="email-error" class="field-error">Enter an address like name@example.com.</p>
```

For feedback while typing (a username that is taken), put the message in an element with
`aria-live="polite"`, which waits until the person pauses. `assertive` interrupts and is for
errors that cannot wait.

Never signal an error with colour alone. The text and an icon with a text alternative carry
the message; the red border only supports it.

## Buttons in forms

- Every form has a submit button. Enter in a text field submits the form through it
  (long-standing behaviour, not re-read).
- `type="reset"` clears the form. MDN's own note: "this behavior tends to annoy users." Leave
  it out.
- `formaction`, `formmethod` and `formnovalidate` on a submit button override the form's
  `action`, `method` and validation for that button. That gives two actions on one form
  without script.
- Use `method="post"` for anything that changes data. This is long-standing practice, not
  re-read: a GET request can be repeated by a crawler, a prefetch or the back button.

## Sources

- https://developer.mozilla.org/en-US/docs/Web/HTML/Guides/Constraint_validation
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/autocomplete
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/inputmode
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/button
- https://developer.mozilla.org/en-US/docs/Web/Accessibility/Guides/Understanding_WCAG/Text_labels_and_names
- https://www.w3.org/WAI/tutorials/forms/notifications/
- https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- https://web.dev/baseline/2023
