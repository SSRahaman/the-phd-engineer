[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Download a backup of everything

A backup is one file with everything in your dashboard. Keep one in a place of your own, in case the dashboard is ever lost. Passwords and keys come in a second file that is locked with a passphrase.

Only an owner can download these files. You can check, open and read a backup, and you can [load it on a Mac mini of your own](#load-a-backup-on-your-own-mac-mini).

## Download the backup

1. Open [Settings → Backup](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=backup).
2. Choose **Download backup**. The page says that the download has started, and your browser shows how far it is.
3. Leave the browser open and the computer awake until the browser says that the file is finished. A large dashboard takes some minutes. You can go on working in the dashboard.
4. [Check the file](#check-a-file) before you rely on it. The command for it is on the same page.

![The page Settings, Backup with Download backup and the command that checks the file](screen%20shots/backup-download.webp)

The name has the date in it, for example `phd-backup-2026-12-27.tar.gz`. Something you change during the download may be missing from the file. Download it again when that matters. On Google Cloud each download reads everything once, and Google charges a little for it.

## Download the credentials file

The backup holds no passwords and no keys, so that a lost backup does not open your other accounts. They are in the credentials file.

1. Think of a passphrase. Use at least 10 characters. Several words are hard to guess and easy to remember. One word with a number after it, like `password123`, is refused.
2. Save it in your password manager first. **Without the passphrase nobody can open the file, and nobody can find the passphrase for you.**
3. On the same page, under **Credentials file**, type it twice.
4. Choose **Download credentials file**. The page says how many Git accounts, passwords and settings the file holds.

![The credentials file on the same page, with the passphrase typed twice and the button to download it](screen%20shots/credentials-file.webp)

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

![Terminal after the check of a backup, which says that the backup is complete and what it holds](screen%20shots/backup-check.webp)

| What it says | What to do |
| --- | --- |
| **This backup is complete** | Compare the number of projects and cards with your dashboard. The file is good. |
| **This backup is NOT complete** | The download stopped too early. Delete the file and download it again. |
| **This file is DAMAGED** | Some of it has changed. Delete the file and download it again. |
| **This credentials file is whole, and the passphrase opens it** | The file is good. |
| **It cannot be opened** | Type the passphrase again. If it is right, the file was changed. Download a new one. |
| **This is a folder** | Drag the downloaded file into the window, not the folder that a double-click made from it. If Safari unpacked the file by itself, turn off **Open “safe” files after downloading** in Safari’s settings under **General**, and download it again. |

## Load a backup on your own Mac mini

The setup of the dashboard on a Mac mini can load a backup. It starts a new dashboard with it, or puts it in the place of the one that is on the Mac already. A backup cannot be loaded into a dashboard on Google Cloud.

1. [Check the backup](#check-a-file). Then copy it and the credentials file into **Downloads** on the Mac mini.
2. On the Mac mini, double-click **Setup PhD Engineer**. How you get it is in `deploy/macmini/README.md`, under “The easy way”.
3. On the first page, choose **With a backup that I downloaded**.
4. Type the names of both files and the passphrase.
5. If the page says that this Mac has a dashboard already, type `replace`. The backup takes the place of everything in it. Nothing is merged.
6. Go through the other pages. On the last one, **Preview** reads the whole backup and changes nothing.
7. Choose **Install** to load it. Wait for **The backup is loaded**. The list below that line shows how much the backup holds and how much is on the Mac now. The numbers are the same.

![The first page of the setup on a Mac, with a backup chosen, the names of both files and the passphrase](screen%20shots/mac-setup-backup.webp)

If something is wrong with the backup, the setup stops before it changes the dashboard. What the Mac had before is kept there, and the setup shows where.

### After it is loaded

1. Open the address that the setup shows and sign in with your old password. Do the next steps there, not in the old dashboard.
2. Open **Access → People** and **Guest Portal**. Everybody who had access on the day of the backup has it again, also a person you have removed since. Remove them once more.
3. Open the **Bin**. If you want something back from it, choose **Restore** beside it today. In the coming night the dashboard deletes for good what has been in the Bin longer than the days under **Settings → Files**.
4. On each computer where you use Claude Code, open Terminal and run `phd login --url` with the new address. Then run `phd link` in the folder of each project. Until then the folder belongs to the old dashboard.
5. Open **Settings → Cloud** in the new dashboard. It shows whether everything works.
6. Stop using the old dashboard. What you change there does not come to the new one.

| | With the credentials file | Without it |
| --- | --- | --- |
| Your password | As before | It is the setup code of the Mac now. The setup says how to see it. Choose a new one under **Access → Password** |
| Other people | Sign in with their old passwords | Remove and invite them again under **Access**. Their work stays |
| Sign in with Google or GitHub | The setup asks whether you want to use it here too. Add the new address at Google or GitHub, as the setup says | Set it up again |
| Git accounts | Work | Add each one again under **Settings → Git credentials** |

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

## Go back to a nightly copy on a Mac mini

A Mac mini makes a copy of the whole dashboard each night at 3:17 and keeps the last 14. When something was changed or deleted by mistake, you can go back to one of them. (For one card, note or file, look into the **Bin** first.)

1. Open **Terminal** on the Mac mini.
2. Paste this line and press Return. It asks for the password of the Mac, which stays invisible while you type. Then it lists the copies, each with its day and time.

   ```sh
   sudo /opt/phd/bin/phdctl restore
   ```

3. Type the same line again with the name of a copy behind it, and press Return.
4. Read what it says. Then type `replace` and press Return. With any other word nothing changes.
5. Wait for **loaded: the database and the files**. The dashboard is off for about a minute.

![Terminal on the Mac mini: the list of the nightly copies, and one of them loaded](screen%20shots/mac-restore.webp)

What you saved after that copy is not in it. It is not lost either: what the dashboard had before is put aside. The last lines show the command that goes back to it, and the one that deletes it when you are sure. Until you delete it, it takes as much room on the disk as before.

If you want something back from the **Bin**, take it out on the same day. In the coming night the dashboard deletes for good what has been in the Bin longer than the days under **Settings → Files**.

## If something goes wrong

| What you see | What to try |
| --- | --- |
| No **Backup** tab in Settings | You are signed in as a member. Ask an owner of the dashboard. |
| The browser says that the download failed | Keep the computer awake and start again. If it fails again, open **Access → Audit**. The line **A backup download broke off** says why. |
| It fails after about an hour | Google Cloud ends each download after 60 minutes. Use a faster connection. |
| **Two backup downloads are running already** | Wait for one to finish, or stop one in your browser’s list of downloads. |
| **Your sign-in has ended** | Reload the page, sign in and start again. |
| `npm` cannot be found | Install Node.js, open a new Terminal window and repeat the check. |
| The setup of the Mac names **two files whose names the disk takes for one** | A Mac makes no difference between `Report.pdf` and `report.pdf`. In the old dashboard, open the project’s **Files** tab, then **Assets**, and move one of them to another folder. Download the backup again and start the setup again. |
| The setup of the Mac stopped in the middle, or the power failed | Start it again with the same files. The Mac has all of the old data or all of the new, never a mixture. |
| **This copy is damaged**, on a Mac mini | Nothing was changed. Take the next older copy of the list. |

---

[← Previous](11-help.md)  ·  [Contents](README.md)  ·  [Next · Several services in one folder →](13-several-services.md)
