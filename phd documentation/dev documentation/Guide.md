# The Guide in the dashboard

The Guide is written for a person with no technical background. The owner asked for this on 22 December 2026. The text is in `src/lib/guide.ts`, and `src/components/GuideView.tsx` shows it. Claude reads the same text with `phd_guide`.

## Write a section

- Say what the feature does for the reader, then how to use it.
- Explain a technical word where it first appears, or add it to **Words you will see**.
- For each command, name the folder. After the steps, say what the reader should see.
- Put what only Claude needs in the last section.
- Start each numbered list at 1 and keep it in one piece. A command that belongs to a step stands three spaces in, with an empty line before and after it. At the left edge it ends the list, and the next step gets the number 1.
- A command block can be pasted into a Terminal as it stands. The Mac’s own shell knows no remark after `#` there, so what a command does stands in the text above it, or beside it in a table. What a person fills in is written in capitals, such as `YOUR-PROJECT`. Join two steps with `&&` when the second must not run after the first has failed. `test/commandBlocks.test.ts` holds this for every page.

`GuideSection.group` sets the heading on the left. Keep the sections of one group together. Previous and Next follow the order of the list. Keep the `id` of a section, because links use it.

The list on the left stays in view, so a new section always starts at its title. Previous and Next also move the focus to that title, after it has changed, so a screen reader reads the new name.

## Show the screens

The owner's rule of 27 December 2026: each section of the Guide and each user page shows the screens it speaks of, and a change of a screen takes its pictures again in the same commit.

1. Describe the picture in `scripts/guide-pictures/shots/`: the page, what is done there, and which buttons get a number.
2. Name it in the text, below the list of steps: `![What the picture shows](/guide/NAME.webp)` in the Guide, `![…](screen%20shots/NAME.webp)` on a user page.
3. Build the dashboard, then run `npm run pictures -- NAME`. It starts the app with made-up data and takes the picture in the light and in the dark look.
4. Look at both. The numbers in the picture are the numbers of the steps.

Use made-up names only. `scripts/guide-pictures/workspace.mjs` has them, and they are the same in every picture. How the command works is in `scripts/guide-pictures/README.md`.

The Guide's pictures are packed with the app. `MarkdownViewer` puts them in after the text was cleaned, so no text can bring a picture of its own this way. The browser loads the look that is shown and not the other one. Claude gets the text without them, because `phd_guide` answers with words.

`test/guidePictures.test.ts` fails when a section or a page has no picture, when one is missing, and when nothing uses one.

## Keep three guides in agreement

**Connect a computer** and **Control background sync** are also in `GUIDE.md` and in user chapter 05. Change them together.

**Several services in one folder** has the same steps as user chapter 13, and **Code and GitHub accounts** the same as chapter 03. The chapters add the reasons, the rarer cases and a table for when something goes wrong. A step that changes is changed in both. `test/guide.test.ts` runs the lines that give a service its own repository, as both print them, and fails when a `.env` file would get into Git.

`test/guide.test.ts` checks that each link, `phd` command and tool exists, that no Markdown is left over as text, and that every line on background sync says the same in the three places. It also looks up each button and tab that the Guide, `GUIDE.md`, `START-HERE.md` and the user pages tell a reader to choose, press, tick or open. When the words are on no screen of ours, the test names them. Words of GitHub, macOS and Frappe are on a short list in the test (`elsewhere`).

**A Frappe bench and all its apps** has the same steps and the same step numbers as user chapter 14, so one picture serves both. Follow them in a real bench before you change them: the words of `bench` are not ours, and `phd link --all` is what keeps the passwords of a bench out of Git.

**A mobile app with a Frappe app behind it** has the same steps and step numbers as user chapter 15. The chapter adds the reasons, the official pages of Android and Apple, and a table for when something goes wrong. The commands and the clicks were done on a practice bench with Frappe 16.68.0 on 28 December 2026, and another computer asked the site by its number, as a phone does. No phone, no simulator and no real Claude Code was there. Some of its facts are easy to lose:

- A bench works only in the folder in which it was made. So the page has two ways to connect: one folder around both, or two places that are connected in the dashboard. It never says "move the bench".
- `bench use` counts only after a new `bench start`. Before it, a phone that asks for the number of the computer gets the page **Not Found**.
- `allow_cors` needs no new start, but a running site keeps its settings for up to a minute. A site that was asked every second took it after 11 and 13 seconds, so the page says "within a minute".
- An app that is built for Android 17 reaches nothing in its own network before it has asked for `ACCESS_LOCAL_NETWORK` and the person has allowed it, as on an iPhone. The call then waits and fails, with no word about the reason ([Android Developers](https://developer.android.com/privacy-and-security/local-network-permission)).
- In an **OAuth Client**, the address must stand under **Redirect URIs** too, and alone. With an empty field Frappe refuses the sign-in at its beginning. With two addresses on two lines it refuses at the end, when the app asks for the token. With no role under **Allowed Roles**, Frappe writes **Desk User** there, and customers cannot sign in.
- The OAuth Client says who may sign in, the DocType who may make and see a record. With **All** in the first and no right in the second, the sign-in works and every order is refused.

Frappe also gives a token to an app that leaves PKCE out. So the sentence for Claude names PKCE, and it must stay in it.

One picture shows Frappe's own desk and needs a practice site: see `scripts/guide-pictures/README.md`.
