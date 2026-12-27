/* Written by scripts/guide-pictures/run.mjs. Do not edit. */
import type { ShippedPicture } from "../../MarkdownViewer";
import addCard from "./add-card.webp";
import addCardDark from "./add-card.dark.webp";
import backupDownload from "./backup-download.webp";
import backupDownloadDark from "./backup-download.dark.webp";
import binRestore from "./bin-restore.webp";
import binRestoreDark from "./bin-restore.dark.webp";
import docsRead from "./docs-read.webp";
import docsReadDark from "./docs-read.dark.webp";
import driveUpload from "./drive-upload.webp";
import driveUploadDark from "./drive-upload.dark.webp";
import filesUnused from "./files-unused.webp";
import filesUnusedDark from "./files-unused.dark.webp";
import home from "./home.webp";
import homeDark from "./home.dark.webp";
import macSetupBackup from "./mac-setup-backup.webp";
import macSetupBackupDark from "./mac-setup-backup.dark.webp";
import newProject from "./new-project.webp";
import newProjectDark from "./new-project.dark.webp";
import searchBox from "./search-box.webp";
import searchBoxDark from "./search-box.dark.webp";
import shareDocs from "./share-docs.webp";
import shareDocsDark from "./share-docs.dark.webp";

export const PICTURES: Readonly<Record<string, ShippedPicture>> = {
  "/guide/add-card.webp": { light: addCard, dark: addCardDark },
  "/guide/backup-download.webp": { light: backupDownload, dark: backupDownloadDark },
  "/guide/bin-restore.webp": { light: binRestore, dark: binRestoreDark },
  "/guide/docs-read.webp": { light: docsRead, dark: docsReadDark },
  "/guide/drive-upload.webp": { light: driveUpload, dark: driveUploadDark },
  "/guide/files-unused.webp": { light: filesUnused, dark: filesUnusedDark },
  "/guide/home.webp": { light: home, dark: homeDark },
  "/guide/mac-setup-backup.webp": { light: macSetupBackup, dark: macSetupBackupDark },
  "/guide/new-project.webp": { light: newProject, dark: newProjectDark },
  "/guide/search-box.webp": { light: searchBox, dark: searchBoxDark },
  "/guide/share-docs.webp": { light: shareDocs, dark: shareDocsDark },
};
