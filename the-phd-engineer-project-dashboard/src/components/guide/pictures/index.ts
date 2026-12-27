/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import accountRenew from "./account-renew.webp";
import accountRenewDark from "./account-renew.dark.webp";
import addAccount from "./add-account.webp";
import addAccountDark from "./add-account.dark.webp";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import codeGit from "./code-git.webp";
import codeGitDark from "./code-git.dark.webp";
import firstPush from "./first-push.webp";
import firstPushDark from "./first-push.dark.webp";
import gitAccount from "./git-account.webp";
import gitAccountDark from "./git-account.dark.webp";
import gitAccountNew from "./git-account-new.webp";
import gitAccountNewDark from "./git-account-new.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import linkAllDone from "./link-all-done.webp";
import linkAllDoneDark from "./link-all-done.dark.webp";
import linkAllPlan from "./link-all-plan.webp";
import linkAllPlanDark from "./link-all-plan.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";
import projectAccount from "./project-account.webp";
import projectAccountDark from "./project-account.dark.webp";
import serviceAccount from "./service-account.webp";
import serviceAccountDark from "./service-account.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/account-renew.webp": { light: accountRenew, dark: accountRenewDark },
  "/guide/add-account.webp": { light: addAccount, dark: addAccountDark },
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/code-git.webp": { light: codeGit, dark: codeGitDark },
  "/guide/first-push.webp": { light: firstPush, dark: firstPushDark },
  "/guide/git-account.webp": { light: gitAccount, dark: gitAccountDark },
  "/guide/git-account-new.webp": { light: gitAccountNew, dark: gitAccountNewDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/link-all-done.webp": { light: linkAllDone, dark: linkAllDoneDark },
  "/guide/link-all-plan.webp": { light: linkAllPlan, dark: linkAllPlanDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
  "/guide/project-account.webp": { light: projectAccount, dark: projectAccountDark },
  "/guide/service-account.webp": { light: serviceAccount, dark: serviceAccountDark },
};
