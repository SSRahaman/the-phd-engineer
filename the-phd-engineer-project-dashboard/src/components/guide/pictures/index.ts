/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import board from "./board.webp";
import boardDark from "./board.dark.webp";
import boardWords from "./board-words.webp";
import boardWordsDark from "./board-words.dark.webp";
import cardForm from "./card-form.webp";
import cardFormDark from "./card-form.dark.webp";
import checkCard from "./check-card.webp";
import checkCardDark from "./check-card.dark.webp";
import claudeLog from "./claude-log.webp";
import claudeLogDark from "./claude-log.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";
import phdPull from "./phd-pull.webp";
import phdPullDark from "./phd-pull.dark.webp";
import sessionRename from "./session-rename.webp";
import sessionRenameDark from "./session-rename.dark.webp";
import sessionsFind from "./sessions-find.webp";
import sessionsFindDark from "./sessions-find.dark.webp";
import skillAdd from "./skill-add.webp";
import skillAddDark from "./skill-add.dark.webp";
import skillPublish from "./skill-publish.webp";
import skillPublishDark from "./skill-publish.dark.webp";
import skillsAutoSync from "./skills-auto-sync.webp";
import skillsAutoSyncDark from "./skills-auto-sync.dark.webp";
import sopAddStep from "./sop-add-step.webp";
import sopAddStepDark from "./sop-add-step.dark.webp";
import sopEditStep from "./sop-edit-step.webp";
import sopEditStepDark from "./sop-edit-step.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/board-words.webp": { light: boardWords, dark: boardWordsDark },
  "/guide/board.webp": { light: board, dark: boardDark },
  "/guide/card-form.webp": { light: cardForm, dark: cardFormDark },
  "/guide/check-card.webp": { light: checkCard, dark: checkCardDark },
  "/guide/claude-log.webp": { light: claudeLog, dark: claudeLogDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
  "/guide/phd-pull.webp": { light: phdPull, dark: phdPullDark },
  "/guide/session-rename.webp": { light: sessionRename, dark: sessionRenameDark },
  "/guide/sessions-find.webp": { light: sessionsFind, dark: sessionsFindDark },
  "/guide/skill-add.webp": { light: skillAdd, dark: skillAddDark },
  "/guide/skill-publish.webp": { light: skillPublish, dark: skillPublishDark },
  "/guide/skills-auto-sync.webp": { light: skillsAutoSync, dark: skillsAutoSyncDark },
  "/guide/sop-add-step.webp": { light: sopAddStep, dark: sopAddStepDark },
  "/guide/sop-edit-step.webp": { light: sopEditStep, dark: sopEditStepDark },
};
