/*
  A page of a practice Frappe site, for the one picture that shows Frappe itself (`site:` in shots/mobile.mjs). The site is not part of this
  repository, so its pictures are taken only when its address and its password are named:

      PHD_PICTURE_SITE=http://localhost:8000 PHD_PICTURE_SITE_PASSWORD=… npm run pictures -- mobile-oauth

  Without them the picture that is there stays, and the run says so. The README says what the site needs.

  >>> RULE: a site with made-up data only, never one that people work with: the picture is public.
*/
import { openStage } from "./stage.mjs";

export const practiceSite = () => process.env.PHD_PICTURE_SITE?.replace(/\/+$/, "") || null;

/** Signs in as Administrator and opens a window of its own. */
export async function openSite(browser) {
  const base = practiceSite();
  const reply = await fetch(`${base}/api/method/login`, { method: "POST", body: new URLSearchParams({ usr: "Administrator", pwd: process.env.PHD_PICTURE_SITE_PASSWORD ?? "" }) });
  if (!reply.ok) throw new Error(`the practice site did not let Administrator in (${reply.status})`);
  const cookies = reply.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c.endsWith("="));
  // The stage hides its cookies from the page. Frappe's desk reads `user_id` there, and without it asks to sign in again and again.
  const stage = await openStage(browser, { base, cookies: cookies.filter((c) => c.startsWith("sid=")) });
  await stage.open("/api/method/ping");
  await stage.run(`for (const c of ${JSON.stringify(cookies.filter((c) => !c.startsWith("sid=")))}) document.cookie = c + "; path=/"`);
  // When the look of the browser changes, the desk goes back to the look that this person chose. So the choice changes too.
  const { look } = stage;
  stage.look = async (theme) => { await stage.run(`document.documentElement.dataset.themeMode = ${JSON.stringify(theme)}`); await look(theme); };
  return stage;
}
