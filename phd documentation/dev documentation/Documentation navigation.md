# Documentation navigation

Project Docs and the Guest Portal use `DocPageList`. It shows the pages of the selected audience in the folders they are kept in under `phd documentation`. A folder opens and closes, and says how many pages it holds. The list marks the open page with `aria-current` and scrolls independently of the article on wide screens. On phones, the list sits above the article and takes at most half the screen. Only the documentation layout expands to fill the available width.

## How pages become folders

`src/lib/docs/pageTree.ts` makes every decision without React, so both readers agree. `DocPageList` draws the result.

| Rule | Reason |
| --- | --- |
| A page’s place is its `syncPath` without the audience folder. A page written in the dashboard has no path and sits at the top level. | The audience is already chosen above the list. |
| `README` comes first in its folder, then folders, then the other pages by **file name**, with 2 before 10. | The file name holds the author’s order: `01-start`, `guide (part 2 of 3)`. Titles lose it. |
| Folders that each hold only the next folder are one row, such as **Sales app / Docs**. | The Skills file list does the same. It saves a press that shows nothing new. |
| `sales_app` reads as **Sales app**. The name on disk is in the row’s tooltip. | A Frappe app folder is spelled as code. The reader may not write code. |
| `Guides` and `guides` are one folder. | They are one folder on a Mac. Paths are compared with `pathKeyOf`. |
| Search looks for every word in the title, the file name and the folder names. Title matches come first, each with its folder. | “sales refund” finds **Refund** inside **Sales app**. |

The folders around the open page are open, and so is a folder that is the whole list. Everything else starts closed. `DocPageList` stores only the folders a reader opened or closed, and `openFolders` works out the rest, because the pages arrive after the list does and a sync can add folders at any refresh. Choosing a page never closes a folder. A new level above an open folder is open too.

Rows are ordinary buttons in nested lists with `aria-expanded`, not an arrow-key tree. Guests read on phones, and touch, Tab and screen readers need nothing extra. A project without folders gets the plain list and no folder controls.

## Links between pages

A link such as `[Refunds](../returns/refund.md#who-can-do-this)` opens that page in both readers. The text stays as the author wrote it, so the same link works in an editor and in the ZIP.

| Link | Opens |
| --- | --- |
| `../returns/refund.md` | The page at that place, read from the folder of the page it is written in. Capitals do not matter, as on a Mac |
| `../returns/` | The `README.md` of that folder |
| `refund.md#who-can-do-this` | The page, at that heading. `#who-can-do-this` alone stays on the same page |
| `../page-ID.md` | A page written in the dashboard, under the name it has in a ZIP |

- `linksBetween` in `src/lib/docs/links.ts` finds the page among the pages the reader was given, and nowhere else. `renderMarkdown` asks it for each relative link.
- **A guest’s link to any other page is shown as its words alone.** A page that was not shared and a page that does not exist look the same, so the text does not say that a page is there. The owner sees such a link as it was typed, with its path, to repair it.
- **The open page is part of the web address**, as `page=ID`. The sign-in route treats every `/shared` address as a guest’s, whatever follows the path. A reload, a new tab and signing in as a guest open the same page. `useOpenPage` in `PageText.tsx` writes it. Following a link adds a step to the browser’s history, so Back returns to the page with the link. A choice from the list replaces the step, as tabs do.
- A followed link starts at the title or the heading, and moves the focus there. Its folders open in the list, and full screen stays open. Back in full screen returns to the place where the earlier page was left. It keeps one place for each page, so after a link inside one page Back does not move the text there.
- An answer that arrives late closes and opens nothing else. A person who pressed **Save page** and went to the Board stays there, and a second draft stays open. Text typed after pressing **Save page** stays too, as an edit of the saved page.
- A draft keeps the audience and the app it was started in, because Back changes the address while the editor is open.
- A link can lead to a page for the other audience. The open page decides which list is shown.
- The editor’s preview shows relative links as typed. Opening one there would leave unsaved text.

## Lists of files under the pages

`PathTree` draws the lists below the pages as folders that open and close: **In the repository**, **Folders with code and no README** and **Screenshots**. It uses `buildTree` from the Skills file list.

- Names stay as they are on disk. These are files someone looks up in an editor, and they have no title to show instead.
- A folder without a README can hold another one. `folderPaths` then adds **(this folder)** inside it, so the outer folder keeps its own place in the list.
- The `phd` agent stops at 500 Markdown files and 200 folders (`MAX_DOC_FILES` and `MAX_UNDOCUMENTED` in its `lib/index/walk.mjs`). A full list says **first 500** or **first 200**. Change `atMost` in `DocsTab` with those limits.
- The repository lists are for the owner, in **For developers** at bench or project level. Guests never receive them.
- An audience link names each picture with its folder. A one-page link gives the file name only, and two pictures with one name are both listed.

## Frappe benches

`phd docs sync` files every page at bench level, in one folder per app. Docs therefore opens on **The bench itself**. Pages written in the dashboard for one app are listed under that app in the **App** menu. The project’s own app is always in that menu, even before a computer has reported the bench.

## Keep guest access scoped

- `SharedReader` passes the current `/api/shared` result to `SharedDocs`. Derive audiences, folders, links and selection from that response on every refresh. Only the ID of the open page (in the web address) and the chosen audience are kept.
- The server checks the email, grant, application and page on every request, also for the text of one page. A page outside the grant answers like a page that does not exist. Never fetch the owner’s documentation index from a guest view. A page grant can include images referenced by that page.
- Each page in a guest’s answer carries its `path` inside the audience. For a link to one page it is `null`, so the page does not show which folder it came from. A ZIP the owner allowed still holds the folders, because the links between a page and its pictures need them. Never add folders from another source, because their names would describe pages that were not shared.
- A guest starts on the README, or on the first page outside a folder. They return there when the selected page disappears. A single available audience needs no switcher. Keep `MarkdownViewer` in restricted mode and show ZIP only for a grant that permits download.
- Project Docs keeps its open page and application scope in the web address, and its draft on the screen. Reset the search and the folders when changing the audience or scope. Keep repository details and edit controls in the owner interface.

## Keep an open tab cheap

A list of pages holds titles, folders and dates. The text of a page comes when a reader opens it, because a bench with a thousand pages is about 19 MB with their text.

| Request | Answer |
| --- | --- |
| `GET /api/projects/ID/docs?list=1` | The owner’s list, without text |
| `GET /api/docs/PAGE` | One page with its text, for the owner |
| `GET /api/shared` | What a guest can open. It reads one row for each grant, and a second one for a link to one page, to leave out what is in the Bin or gone |
| `GET /api/shared?id=GRANT&list=1` | A guest’s list, without text. Asked when the link is opened and when the guest comes back to the tab |
| `GET /api/shared?id=GRANT&check=1` | 204 while the link still works, 404 when it does not. With `&page=PAGE` or `&folder=FOLDER` it also asks after that page or folder, so a deleted page leaves the screen. An open tab asks once a minute. It reads the grant, the project and, for a page or folder, one document for each level above it |
| `GET /api/shared?id=GRANT&page=PAGE` | One page’s text, if the grant holds that page at this moment |

- `usePageText` in `PageText.tsx` asks for the text, for both readers. It keeps the text of pages that were opened, and asks again when the list reports another version. The old copy stays on screen until the new one is in. If the new one cannot be loaded, a message above the old copy says so.
- The owner can edit a page once the version in the list is loaded. A draft remembers that version, and a save on an older one is refused with 409.
- Without `list=1` both lists still hold the text. `phd_list_docs` reads it there, and so does a tab that was open while a release went live.
- In Firestore, `listDocInfo` names the fields it wants (`only` in `src/lib/store/rows.ts`), so the text does not leave the database. `omit` is not enough: it drops a column after it was read.
- `ProjectSyncPanel` asks for the sync status when it appears, when the screen shows another list of pages than the last answer was about, when the reader comes back to the tab, and on **Refresh status**. With `PHD_LIVE_UPDATES=1` it also asks once a minute while the tab is visible. One status check reads about 300 rows on the largest project, and every page and card on a server that has just started, so it must never run on a timer by default. Only these checks may ask for the list again, and only when `docsStamp` differs between the status and the list on screen. The checks that run when the panel appears or the list changes must not: while a sync uploads, that would read the list back to back. Keep both rules when you change either request.

## Verify changes

Run `node --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs --test test/docsPageTree.test.ts test/docPageList.test.ts test/docsLinks.test.ts test/projectSync.test.ts test/sharing.test.ts` in the dashboard. In an isolated workspace, share one page, each audience and both audiences with separate accounts. Check opening and closing folders by mouse, touch and keyboard, search by title and folder, no matches, selected page, links between pages, Back, long lists, deep folders, mobile reading, ZIP permissions, full screen and revocation. A guest with the wrong account must never see a page title or a folder name from another grant.
