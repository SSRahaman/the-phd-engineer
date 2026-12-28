[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Manage sign-ins, connected devices and settings

If you use this workspace alone, you can leave **People** as it is. Each computer signs in to the same workspace. You can also assign [different GitHub accounts](03-github.md) to projects without creating more dashboard users.

## Open the Guest Portal as a reader

1. Open the link the owner sent you, or go to the [Guest Portal](https://phd-engineer-322707862847.asia-south1.run.app/shared).
2. Choose **Sign in with Google** and select the account whose email you gave the owner. If you have several accounts and see **Access unavailable**, choose **Try another Google account**.
3. Open an item in the list. It can be a page, several documents, a Drive folder or a project overview.
4. Choose **Sign out** when you are finished, especially on a shared computer.

![The Guest Portal with two shared items, the reader's email address and Sign out](screen%20shots/guest-portal.webp)

You see only what was shared with this email address. You can read the material and open Markdown in full screen. [Read shared documentation](Reading%20shared%20documentation.md) shows how to find a page. **Download ZIP** appears on documentation only if the owner allowed it.

## Share a project as the owner

1. Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects) and select the right project. Read its name, description and the card titles: the reader will see them.
2. Choose **Share project** at the top right.
3. Type the reader’s Google account email.
4. Choose **Grant view access**. The reader appears under **People with access**.
5. Choose **Copy link** beside the reader and send the link to that person yourself.

![The window Share project with a reader's email address and the button Grant view access](screen%20shots/share-project.webp)

The link shows the project name and description, board names, columns and card titles. Card details, prompts, conversations, documents and files stay private. If the reader also needs a guide or files, share [documentation](08-knowledge.md) or a [Drive folder](09-files.md) separately. Leave **People** unchanged for a guest.

Does the window say **Enable Google sign-in to share**? Then nothing can be shared yet. The owner sets up Google first, as **Access → Sign-in** describes.

## Check or stop guest access

1. Open [Access → Guest Portal](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=guest). Each row is one permission. Match the reader’s email and the item.
2. Choose **Revoke** and confirm.
3. If you want to stop all access, do the same in the other rows with this email.

![Access with the tab Guest Portal, and Copy link and Revoke beside each permission](screen%20shots/guest-links.webp)

A project, page or folder that you delete leaves the reader’s list, and its link opens nothing. When you restore it from the Bin, the link works again. If it should not, revoke the permission.

A parent folder also covers its subfolders. Existing workspace membership gives separate permissions. Files already saved by a reader stay on their computer. To change ZIP permission, revoke the old documentation link and create a new one.

## Review access

1. Open [Access → Browser sessions](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=sessions). It lists each browser where you are signed in. **This browser** is the one you are using.
2. If you left your account open elsewhere, choose **Sign out everywhere else** and confirm. This browser stays signed in.
3. Open the tab **Devices**. Find the old computer by its name and last use, and choose **Revoke** if it should no longer connect. It then has to sign in again.
4. Open **Connected apps**. Choose **Disconnect** for an app you no longer use.
5. Open **Tokens**, which lists the tokens you made yourself. Revoke the ones you do not use. A program that uses one stops connecting until you set it up again.

![Access with the tab Browser sessions, two browsers and Sign out everywhere else](screen%20shots/browser-sessions.webp)

Does the dashboard say **This request cannot be approved** when you connect an app? Then the app asked for something that the dashboard does not have, and nothing was shared. Update the app, and start the connection again from there.

Signing out browsers, disconnecting an app and revoking a device are separate actions. If you lose a computer, follow [Remove a lost computer](#remove-a-lost-computer). Review **Audit** for unfamiliar activity if that tab is available.

## See who did something

1. Open the card and scroll down to **History**.
2. Look at the right end of a line. It says who did it, and when.

![The History of a card, with You, Claude and the name of a colleague at the right](screen%20shots/who-did-it.webp)

| You read | It was |
| --- | --- |
| **You** | You yourself |
| A name | The colleague with this name |
| **Claude** | Claude, also when it worked on your computer |
| **A person** | Somebody of this workspace, but the dashboard does not know who. It keeps that since 28 December 2026 |

You find the same in these places: **Home** under **Recent activity**, a project under **Activity** and under **Knowledge → Memory**, the [Bin](https://phd-engineer-322707862847.asia-south1.run.app/bin), the [Drive](https://phd-engineer-322707862847.asia-south1.run.app/drive) and [Files](https://phd-engineer-322707862847.asia-south1.run.app/files). A guest does not see any of it.

What you delete with a command of `phd`, such as `phd docs sync --delete`, says **Claude** in the Bin. The command and Claude use the same sign-in of your computer, so the dashboard cannot tell them apart.

If nobody else ever used the workspace, every line says **You** or **Claude**. When the owner removes a person, the lines of that person stay and keep the name.

## Change a name

Change your own name:

1. Choose your name at the bottom left. On a phone, open the menu at the top left first.
2. Choose **Change name**.
3. Type the name and choose **Save**.

![The menu of an account at the bottom left, with Change name and Sign out](screen%20shots/change-name.webp)

As the owner, you can change the name of everybody:

1. Open [Access → People](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=people).
2. Choose **Change name** beside the person.
3. Type the name and choose **Save**.

**You should see** the new name at once where you changed it. After a minute it stands on the cards, in the log and in the Bin too, also beside what the person did before. **Access → Audit** has a line about the change.

Nobody can be called **Claude** or **You**, because the dashboard uses these two names itself. If your name is Claude, write your full name.

## Pause just one computer

1. Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) and choose **Mark offline** beside the computer. Check its name first.
2. To go on, choose **Resume device** in the same place. The computer catches up with its next Claude Code session. To do it at once, run `phd context sync` in the linked project folder.

![Devices with Mark offline below Office Mac, and Resume device below Home Mac, which is marked offline](screen%20shots/device-offline.webp)

The pause applies to that computer in all its projects. The files on it stay, and your other computers keep working. Until you resume it, `phd` there says **Device is offline. Resume it in Devices.** Signing in again does not help.

Did the computer sign in with a token from **Access → Tokens**? Then it needs `phd` 0.3.6 or newer: with an older one Claude there can still use the dashboard. A program that uses the token without `phd` is not paused at all. Revoke the token to stop it.

## Remove a lost computer

**Mark offline** does not protect a lost computer, because a pause can be taken back.

1. Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) and choose **Remove** beside the computer.
2. Choose **Remove device**. That signs out `phd` there, but not the browser.
3. Open [Access → Browser sessions](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=sessions) and choose **Sign out** beside the browser of that computer. If you cannot tell which one it is, choose **Sign out everywhere else** and confirm.
4. Open the tab **Password** and choose a new password, because the browser there can have saved the old one. If you sign in with Google or GitHub, sign the computer out there instead.
5. Look through **Connected apps** and **Tokens**, and stop what you do not know.

![Devices with Remove below Office Mac, and the question with Remove device below Home Mac](screen%20shots/device-remove.webp)

**You should see** after step 2 the message that the computer was removed and signed out. If the computer signed in with a token from **Access → Tokens**, a window can open instead:

- **It is not signed out yet:** another computer can be using the same token, so the token still works. Choose **Open Tokens**, then **Revoke** beside the token that the window names. Every computer with this token then has to sign in again.
- **Other computers are signed out too:** they used the same token, and it is revoked now. Run `phd login` on each of them.

Is it the computer of somebody else? As the owner you find their browsers and tokens under **Access → People**, with **Sign-ins** beside that person. The window then has the button **Open People**.

## Switch off background sync or remove the integration

**Background sync** is off unless someone switched it on for that computer. [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) says whether it is on. To switch it off, run `phd context stop` there, from any Terminal folder. Claude can still sync during work. [See what it does](05-connect-mac.md#control-background-sync).

### Remove the Claude Code integration

Close any active Claude Code session first. In Terminal on that computer, run the following commands to remove the integration’s hooks and MCP registration.

```sh
phd context stop
phd setup --remove
```

To sign the agent out as well, run this separately. It also deletes the copies of your cards, notes and log entries that `phd` keeps on that computer.

```sh
phd logout
```

If that computer signed in with a token from **Access → Tokens**, the token still works afterwards. Revoke it there when nothing else uses it.

The installed skill files, project files and previously synced work remain. To reconnect, return to [Connect a computer](05-connect-mac.md).

## Know where to change a setting

| What you need | Where to look |
| --- | --- |
| Appearance | Settings → General |
| Personal and work GitHub accounts | Settings → Git credentials |
| File cleanup | Settings → Files |
| [A copy of everything in one file](12-backup.md) | Settings → Backup |
| Cloud service checks | Settings → Cloud |
| Shared resources and short forms | Settings → Resources or Abbreviations |
| Your dashboard password | Access → Password |
| Your name | Your name at the bottom left → Change name |
| Workspace membership and sign-in methods | Access → People or Sign-in |

Some controls are only visible to the owner. If Google is your only way in, leave it enabled. Keep your current browser signed in while testing any change in a separate private window.

---

[← Previous](09-files.md)  ·  [Contents](README.md)  ·  [Next · Solve common problems →](11-help.md)
