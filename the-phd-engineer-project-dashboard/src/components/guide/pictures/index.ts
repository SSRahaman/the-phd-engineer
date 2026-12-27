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
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/board.webp": { light: board, dark: boardDark },
  "/guide/board-words.webp": { light: boardWords, dark: boardWordsDark },
  "/guide/card-form.webp": { light: cardForm, dark: cardFormDark },
  "/guide/check-card.webp": { light: checkCard, dark: checkCardDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
};
