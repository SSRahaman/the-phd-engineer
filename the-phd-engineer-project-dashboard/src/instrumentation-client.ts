/*
  Next looks for this file and for this name. It calls when another page starts to open, whichever way:
  a link, the search palette, `router.push`, Back. `components/shell/PageWait.tsx` listens.
  >>> It also calls when a page asks for itself again (lib/pageRefresh.ts). That is no other page: no line.
*/
export function onRouterTransitionStart(url: string, type: string): void {
  if (type === "replace" && new URL(url, location.href).href === location.href) return;
  window.dispatchEvent(new Event("phd-page-start"));
}
