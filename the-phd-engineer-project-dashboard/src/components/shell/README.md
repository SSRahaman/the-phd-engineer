# Dashboard shell

`DashboardUpdate` compares the initial page with the release on the shared event stream. A clean tab can reload once. Interaction, an open editor, busy controls or a recent reload leave a manual action instead. `mayBeWriting` in `src/lib/useLive.ts` says when that is, and `ui/LiveRefresh` asks it too. This never installs software on the user's computer.

`ServerAway` is one line at the top of every page while the server cannot be reached, with a button to look again. It stands there from about three seconds after the first look that found nobody, and goes by itself when the server is back. It stays in view while the page is scrolled (`.shell-line`). A list that could not be loaded says so itself (`ui/LoadFailed`).

`SignedOut` stands in the same place when the sign-in has ended, as soon as the person comes back to the page or a request of the page is refused. Its button asks whether the server is there and reloads the page: the server leads to the sign-in and back. A dashboard without sign-in never shows it. How the page finds out is in [Lost connection](../../../../phd%20documentation/dev%20documentation/Lost%20connection.md).

`PageWait` shows that the next page is on its way: a line along the top of the window, and the old page fades. Both start after 0.2 seconds, so a quick page shows neither. Next calls `src/instrumentation-client.ts` at the start of every navigation, and that file tells `PageWait` with the event `phd-page-start`. A page that only reads itself again shows no line. `src/lib/pageRefresh.ts` looks for the line: it never asks for the page on the screen while another one is on its way.

The same file hears of a link to a heading, such as **Skip to content**. The browser follows it alone, and Next has to be told of the new address. Without that, Back to such a place showed another page, and no tab opened there (#card1434).
