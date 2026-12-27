/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import benchApps from "./bench-apps.webp";
import benchAppsDark from "./bench-apps.dark.webp";
import benchCard from "./bench-card.webp";
import benchCardDark from "./bench-card.dark.webp";
import benchGit from "./bench-git.webp";
import benchGitDark from "./bench-git.dark.webp";
import benchGithub from "./bench-github.webp";
import benchGithubDark from "./bench-github.dark.webp";
import benchLink from "./bench-link.webp";
import benchLinkDark from "./bench-link.dark.webp";
import benchNewApp from "./bench-new-app.webp";
import benchNewAppDark from "./bench-new-app.dark.webp";
import benchRule from "./bench-rule.webp";
import benchRuleDark from "./bench-rule.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/bench-apps.webp": { light: benchApps, dark: benchAppsDark },
  "/guide/bench-card.webp": { light: benchCard, dark: benchCardDark },
  "/guide/bench-git.webp": { light: benchGit, dark: benchGitDark },
  "/guide/bench-github.webp": { light: benchGithub, dark: benchGithubDark },
  "/guide/bench-link.webp": { light: benchLink, dark: benchLinkDark },
  "/guide/bench-new-app.webp": { light: benchNewApp, dark: benchNewAppDark },
  "/guide/bench-rule.webp": { light: benchRule, dark: benchRuleDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
};
