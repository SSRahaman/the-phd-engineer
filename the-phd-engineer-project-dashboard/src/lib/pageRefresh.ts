/*
  Asking the server for the page on the screen once more, and knowing when that is owed. No React here
  (test/pageRefresh.test.ts): lib/useRefresh.ts is the hook, components/ui/PageRefresh.tsx decides when.

  >>> RULE: never `router.refresh()`. A tab, an open card and a page of documentation change the address
  and ask for nothing (components/ui/Tabs.tsx). Next remembers the address it drew the page for, refresh()
  asks for the one in the window, and the answer does not fit. What followed (#card1434):
    · Next kept an empty page for Back. After Back no tab opened until a reload;
    · a tab pressed before the answer came loaded the whole page again, and typed words were gone;
    · the reader was thrown to the top of the page.
  `replace` with the address in the window asks once, for exactly that address, and nothing else moves.
  It brings the page without the frame around it (app/layout.tsx). ui/LiveRefresh.tsx renews who is signed in there.
*/

/** The part of Next's router that is needed. */
export interface PageRouter { replace(href: string, options: { scroll: false }): void }

let owed = false;

/** The page has to be read again, and no newer answer is on the screen: held back, on its way, or overtaken by a press on a tab. */
export const refreshOwed = (): boolean => owed;
export const oweRefresh = (): void => { owed = true; };

/** Ask for this page. The answer takes its place, and what is typed, open or scrolled stays. */
export function askForPage(router: PageRouter): void {
  oweRefresh();
  // >>> RULE: not while another page is on its way (components/shell/PageWait.tsx). This one would take its place, and the click would be lost.
  if (document.querySelector(".page-wait")) return;
  router.replace(location.pathname + location.search + location.hash, { scroll: false });
}

/** An answer of the server is on the screen. A new one owes nothing, one that the browser had kept is to be read again. */
export const pageShown = (kept: boolean): void => { owed = kept; };

/*
  Back and Forward show a page as the browser had kept it, so it may be older than what was seen since.
  Next draws it from the same answer as before: the very same objects come again, and a new answer always
  brings new ones. So `part`, any object the server gave to a page, says whether that page was left before.
*/
const left = new WeakSet<object>();
export const partLeft = (part: object): void => { left.add(part); };
export const isKept = (part: object): boolean => left.has(part);
