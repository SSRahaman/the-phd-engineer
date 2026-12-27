/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";
import sopAddStep from "./sop-add-step.webp";
import sopAddStepDark from "./sop-add-step.dark.webp";
import sopEditStep from "./sop-edit-step.webp";
import sopEditStepDark from "./sop-edit-step.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
  "/guide/sop-add-step.webp": { light: sopAddStep, dark: sopAddStepDark },
  "/guide/sop-edit-step.webp": { light: sopEditStep, dark: sopEditStepDark },
};
