/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import accessPeople from "./access-people.webp";
import accessPeopleDark from "./access-people.dark.webp";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import cloudChecks from "./cloud-checks.webp";
import cloudChecksDark from "./cloud-checks.dark.webp";
import connectCommands from "./connect-commands.webp";
import connectCommandsDark from "./connect-commands.dark.webp";
import deviceOffline from "./device-offline.webp";
import deviceOfflineDark from "./device-offline.dark.webp";
import devicesUpdate from "./devices-update.webp";
import devicesUpdateDark from "./devices-update.dark.webp";
import doctorFix from "./doctor-fix.webp";
import doctorFixDark from "./doctor-fix.dark.webp";
import doctorGood from "./doctor-good.webp";
import doctorGoodDark from "./doctor-good.dark.webp";
import firstSignIn from "./first-sign-in.webp";
import firstSignInDark from "./first-sign-in.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import invitePerson from "./invite-person.webp";
import invitePersonDark from "./invite-person.dark.webp";
import linkFolder from "./link-folder.webp";
import linkFolderDark from "./link-folder.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";
import syncOnce from "./sync-once.webp";
import syncOnceDark from "./sync-once.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/access-people.webp": { light: accessPeople, dark: accessPeopleDark },
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/cloud-checks.webp": { light: cloudChecks, dark: cloudChecksDark },
  "/guide/connect-commands.webp": { light: connectCommands, dark: connectCommandsDark },
  "/guide/device-offline.webp": { light: deviceOffline, dark: deviceOfflineDark },
  "/guide/devices-update.webp": { light: devicesUpdate, dark: devicesUpdateDark },
  "/guide/doctor-fix.webp": { light: doctorFix, dark: doctorFixDark },
  "/guide/doctor-good.webp": { light: doctorGood, dark: doctorGoodDark },
  "/guide/first-sign-in.webp": { light: firstSignIn, dark: firstSignInDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/invite-person.webp": { light: invitePerson, dark: invitePersonDark },
  "/guide/link-folder.webp": { light: linkFolder, dark: linkFolderDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
  "/guide/sync-once.webp": { light: syncOnce, dark: syncOnceDark },
};
