/*
  Next looks for this file and for this name. It calls when another page starts to open, whichever way:
  a link, the search palette, `router.push`, Back. `components/shell/PageWait.tsx` listens.
  >>> It also calls when a page asks for itself again (lib/pageRefresh.ts). That is no other page: no line.
*/
export function onRouterTransitionStart(url: string, type: string): void {
  if (type === "replace" && new URL(url, location.href).href === location.href) return;
  window.dispatchEvent(new Event("phd-page-start"));
}

/*
  A link to a heading ("Skip to content") is followed by the browser alone, and Next takes no notice of the new
  address. Then the page cannot ask for itself again, and Back to this place shows another page, where no tab opens
  (#card1434). `replaceState` is Next's own here. It learns the address, and marks the place as one of its pages.
*/
window.addEventListener("popstate", (e) => { if (!e.state) window.history.replaceState(null, "", location.href); });
