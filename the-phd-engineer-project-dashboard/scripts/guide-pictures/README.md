# Pictures of the Guide and of the user pages

Every section of the **Guide** and every page of `phd documentation/user documentation` shows the screens it speaks of (rule of the
owner, 27 Dec 2026). One command takes the pictures again, with made-up names, from the production build of this folder.

Make the build that the pictures show first: `PHD_MODE=local npx next build`. Then:

| Command | What it takes |
|---|---|
| `npm run pictures` | All of them |
| `npm run pictures -- add-card home` | Only these two |
| `npm run pictures -- --look /tmp/look` | All of them, into another folder, to look at first |

It needs Chrome, Chromium, Edge or Brave on the computer (`PHD_BROWSER` names another one). Nothing is asked over the internet.

| File | What it does |
|---|---|
| `run.mjs` | The command. Takes each picture in the light and in the dark look, cuts it out, writes it where it is named |
| `shots/*.mjs` | The pictures, in groups. A group has an app and a browser of its own, so the groups run side by side |
| `stage.mjs` | The browser window: opens, clicks, types, and draws the numbers beside the buttons |
| `workspace.mjs` | The made-up workspace: projects, cards, computers, conversations |
| `app.mjs`, `outside.mjs` | Starts the app with data in memory, files in a temporary folder and a made-up owner. A made-up GitHub and a made-up Google answer in place of the real ones |
| `terminal.mjs`, `terminal/*.txt` | A window of Terminal. Its words are what the command really printed in a test run |
| `site.mjs` | A page of a practice Frappe site, for the one picture that shows Frappe itself (`site:` in a shot) |

## Add or change a picture

1. Describe it in the file of its group in `shots/`: the page, what is done there, which buttons get a number, what is cut out.
2. Name it in the text. In the Guide (`src/lib/guide.ts`): `![What the picture shows](/guide/NAME.webp)`. On a user page:
   `![What the picture shows](screen%20shots/NAME.webp)`. The same picture can be in both. `GUIDE.md` is a user page too, and names it as
   `phd%20documentation/user%20documentation/screen%20shots/NAME.webp`.
3. Run the command with its name, and look at both looks.

Three things that save time:

- **A dashboard that nobody owns yet**, or one with other settings: `startApp({ claimed: false, env })`. `shots/people.mjs` starts one
  beside the usual app and opens it as `127.0.0.1`, because both would keep their cookies under the name `localhost`.
- **Something that is another one each time** (a time, a code, an address): `rewrite` gives it a fixed word. Without it each run makes
  a new picture.
- **A button in a part that is closed** counts as visible. Where two buttons have the same words, name the right one with `{ css }`.

A picture whose name is gone from the text is removed by the next run. `test/guidePictures.test.ts` finds a section or a page without
a picture, a picture that is missing, and one that nothing uses.

## The picture that shows Frappe

`mobile-oauth` shows a form in Frappe's own desk. Frappe is not part of this repository, so this picture needs a site that runs. It has to be
a practice site with made-up data, with the setup finished and with a role `Customer Shop`:

```bash
PHD_PICTURE_SITE=http://localhost:8000 PHD_PICTURE_SITE_PASSWORD='…' npm run pictures -- mobile-oauth
```

The password is the one of **Administrator**. The form is filled in and not saved, so the site stays as it was and no secret is in the picture.
Without `PHD_PICTURE_SITE` the run says `kept` and leaves the picture as it is. Take it again when Frappe changes the form, for a new major
version at the latest.

## Rules

- **The numbers in the picture are the numbers of the steps** beside it. Only what the reader has to press gets one.
- A part of the screen can carry a word in place of a number (`number: "Lane"`). Without `number` there is a ring only.
- A picture stands after its list of steps, not inside: a list that is broken by a picture starts again at 1.
- The words in the brackets say what is to be seen, in a full phrase. Somebody who cannot see the picture hears them.
- The Guide is read on phones too, and a wide picture is too small there. Open a page of lists in a window of 560 to 640 px (`size`): its rows then stand below each other, and the words stay readable.
- **Made-up names only**, and the same everywhere: `workspace.mjs` has them. Never a real project, person, address or folder.
- Cut out what the step is about. A whole window is right only when the reader has to find something in it.
- Terminal shows a real run, in a window of 80 letters, as macOS opens it. A line that begins with `$ ` is typed by the person; `[2] ` before it gives it the number of the step.

## How the app shows them

The Guide's pictures are packed with the app (`src/components/guide/pictures`, `index.ts` is written by the command), so they need no
sign-in of their own and are kept by the browser. `MarkdownViewer` puts them in after the text was cleaned: both looks, and the style
sheet hides one, which the browser then does not load. A click shows the picture in its own size. Claude gets the Guide without them.
