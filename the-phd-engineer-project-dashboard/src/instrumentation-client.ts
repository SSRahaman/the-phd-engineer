/*
  Next looks for this file and for this name. It calls when another page starts to open, whichever way:
  a link, the search palette, `router.push`, Back. `components/shell/PageWait.tsx` listens.
*/
export function onRouterTransitionStart(): void { window.dispatchEvent(new Event("phd-page-start")); }
