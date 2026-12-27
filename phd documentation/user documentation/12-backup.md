[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Download a backup of everything

A backup is one file with everything in your dashboard. Keep one in a place of your own, in case the dashboard is ever lost. Passwords and keys come in a second file that is locked with a passphrase.

Only an owner can download these files. **Loading a backup into a new dashboard comes in a later version.** Until then it is a copy that you can check, open and read.

## Download the backup

1. Open [Settings → Backup](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=backup).
2. Choose **Download backup**. The page says that the download has started, and your browser shows how far it is.
3. Leave the browser open and the computer awake until the browser says that the file is finished. A large dashboard takes some minutes. You can go on working in the dashboard.
4. [Check the file](#check-a-file) before you rely on it.

![Settings, Backup: the button for everything in one file, and the credentials file below it](screen%20shots/backup.png)

The name has the date in it, for example `phd-backup-2026-12-27.tar.gz`. Something you change during the download may be missing from the file. Download it again when that matters. On Google Cloud each download reads everything once, and Google charges a little for it.

## Download the credentials file

The backup holds no passwords and no keys, so that a lost backup does not open your other accounts. They are in the credentials file.

1. Think of a passphrase. Use at least 10 characters. Several words are hard to guess and easy to remember. One word with a number after it, like `password123`, is refused.
2. Save it in your password manager first. **Without the passphrase nobody can open the file, and nobody can find the passphrase for you.**
3. On the same page, under **Credentials file**, type it twice.
4. Choose **Download credentials file**. The page says how many Git accounts, passwords and settings the file holds.

If the page says **Not in it** and names a Git account, the dashboard can no longer read that token. Add the account again in [GitHub accounts](03-github.md), then download the file again.

## Check a file

A download can stop halfway. This check reads the whole file and tells you. You need [Node.js](https://nodejs.org) 24 or newer and the folder with the code of PhD Engineer. You have that folder on the computer from which you put the dashboard online. Nothing else has to be installed, and the file does not leave your computer.

1. Open Terminal. Type `cd` and a space, drag the folder `the-phd-engineer-project-dashboard` from Finder into the window and press **Return**.
2. Copy the command from the Backup page and paste it. Do not press Return yet.

```sh
npm run backup:check --
```

3. Type a space, drag the downloaded file into the window and press **Return**.
4. For a credentials file, type the passphrase and press **Return**. The letters do not show.

| What it says | What to do |
| --- | --- |
| **This backup is complete** | Compare the number of projects and cards with your dashboard. The file is good. |
| **This backup is NOT complete** | The download stopped too early. Delete the file and download it again. |
| **This file is DAMAGED** | Some of it has changed. Delete the file and download it again. |
| **This credentials file is whole, and the passphrase opens it** | The file is good. |
| **It cannot be opened** | Type the passphrase again. If it is right, the file was changed. Download a new one. |
| **This is a folder** | Drag the downloaded file into the window, not the folder that a double-click made from it. If Safari unpacked the file by itself, turn off **Open “safe” files after downloading** in Safari’s settings under **General**, and download it again. |

## Keep the files safe

- Anyone who has the backup can read all of it, also what was written in Claude sessions. Keep it where only you can open it, and do not send it by e-mail.
- Keep the credentials file and its passphrase in different places.
- A backup does not renew itself. Download a new one from time to time, and delete the old ones you no longer need.

## What the files hold

| | Backup | Credentials file |
| --- | --- | --- |
| Projects, boards, cards, notes, documentation | Yes | No |
| The Drive, pictures and every other uploaded file | Yes | No |
| Claude sessions and the skills library | Yes | No |
| People, their roles and the settings of the dashboard | Yes | No |
| Passwords, protected so that nobody can read them | No | Yes |
| Tokens of your Git accounts | No | Yes |
| Keys that connect the dashboard to Google, GitHub or a storage service | No | Yes |
| Browser sign-ins, access tokens of computers and apps, open invitations | No | No |

The last row is in neither file on purpose. A copy could bring back an access that you had already taken away. **The whole list** on the Backup page names everything.

To look inside a backup, double-click it on a Mac. `README.txt` in the new folder says what is where. Keep the downloaded file too, because the check needs it.

## If something goes wrong

| What you see | What to try |
| --- | --- |
| No **Backup** tab in Settings | You are signed in as a member. Ask an owner of the dashboard. |
| The browser says that the download failed | Keep the computer awake and start again. If it fails again, open **Access → Audit**. The line **A backup download broke off** says why. |
| It fails after about an hour | Google Cloud ends each download after 60 minutes. Use a faster connection. |
| **Two backup downloads are running already** | Wait for one to finish, or stop one in your browser’s list of downloads. |
| **Your sign-in has expired** | Reload the page, sign in and start again. |
| `npm` cannot be found | Install Node.js, open a new Terminal window and repeat the check. |

---

[← Previous](11-help.md)  ·  [Contents](README.md)  ·  [Next · Keep several services in one master folder →](13-several-services.md)
