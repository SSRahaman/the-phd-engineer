import type { Metadata, Viewport } from "next";
import "./globals.css";
import { publicRuntime } from "@/lib/runtime";
import { currentUser } from "@/lib/auth/current";
import { RuntimeProvider } from "@/components/RuntimeProvider";
import { AppShell } from "@/components/AppShell";
import { Toaster } from "@/components/Toaster";
import { AppContextMenu } from "@/components/AppContextMenu";
import { THEME_COLOR, THEME_KEY } from "@/components/ui/tokens";

export const metadata: Metadata = {
  title: { default: "PhD Engineer", template: "%s · PhD Engineer" },
  description: "Projects, boards and Claude Code sessions, kept in one place across your devices.",
  applicationName: "PhD Engineer",
  appleWebApp: { capable: true, title: "PhD", statusBarStyle: "default" },
};

/*
  >>> `viewport-fit=cover` lets the page run under a phone's notch and home indicator; the top
  bar and the bottom sheets then pad themselves with `env(safe-area-inset-*)` (globals.css).
  Without it an installed app shows letterbox bars in the wrong colour.
*/
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLOR.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark },
  ],
};

/*
  >>> RULE: the theme is decided BEFORE first paint, by this script, in <head>. A component that
  set it after hydration would show the light page for a moment to someone who chose dark.
  The saved choice wins; with none, the OS preference; ThemeToggle only flips and saves it.
  It is a string (not a function's source) so it is exactly what was reviewed, and it must stay
  free of anything a minifier could rename.
*/
const THEME_SCRIPT = `(function(){var d=document.documentElement,t=null;try{t=localStorage.getItem(${JSON.stringify(THEME_KEY)})}catch(e){}if(t!=="dark"&&t!=="light"){t=window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}d.dataset.theme=t})()`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  /*
    >>> RESTRICTION: only `publicRuntime()` and the signed-in person's display fields cross to the
    browser. Never widen this object — it is serialised into every page.
  */
  const runtime = { ...publicRuntime(), user: await currentUser() };
  return (
    // suppressHydrationWarning: `data-theme` is stamped by the script above, before React arrives.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <RuntimeProvider value={runtime}>
          <AppShell>{children}</AppShell>
          <Toaster />
          <AppContextMenu />
        </RuntimeProvider>
      </body>
    </html>
  );
}
