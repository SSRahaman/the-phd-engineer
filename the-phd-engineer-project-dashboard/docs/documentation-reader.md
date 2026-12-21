# Documentation navigation

Project Docs and the Guest Portal use `DocPageList`. The list filters titles inside the selected audience. It shows each page’s update time and marks the open page with `aria-current`. It scrolls independently of the article on wide screens. On phones, the list sits above the article. Only the documentation layout expands to fill the available width.

## Keep guest access scoped

- `SharedReader` passes the current `/api/shared` result to `SharedDocs`. Derive audiences and selection from that response on every refresh. Store only a selection ID and the chosen audience.
- The server checks the email, grant, application and page. Never fetch the owner’s documentation index from a guest view. A page grant can include images referenced by that page.
- A guest sees the first available page when the selected page disappears. A single available audience needs no switcher. Keep `MarkdownViewer` in restricted mode and show ZIP only for a grant that permits download.
- Project Docs keeps its own open page, draft and application scope. Reset the search when changing the audience or scope. Keep repository details and edit controls in the owner interface.

## Verify changes

Run `node --disable-warning=ExperimentalWarning --import ./test/resolve-ts.mjs --test test/sharing.test.ts` in the dashboard. In an isolated workspace, share one page, each audience and both audiences with separate accounts. Check title search, no matches, selected page, long lists, mobile reading, ZIP permissions, full screen and revocation. A guest with the wrong account must never see a page title from another grant.
