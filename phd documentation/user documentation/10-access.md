[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Manage sign-ins, connected devices and settings

If you use this workspace alone, you can leave **People** as it is. Each computer signs in to the same workspace. You can also assign [different GitHub accounts](03-github.md) to projects without creating more dashboard users.

## Open the Guest Portal as a reader

1. Open the link the owner sent you, or go to the [Guest Portal](https://phd-engineer-322707862847.asia-south1.run.app/shared).
2. Choose **Sign in with Google** and select the account whose email you gave the owner. If you have several accounts and see **Access unavailable**, choose **Try another Google account**.
3. Open a listed item. You might see a single page, several documents, a Drive folder or a project overview. You can read the material and open Markdown in full screen. **Download ZIP** appears on documentation only if the owner enabled it.
4. Choose **Sign out** when finished, especially on a shared computer.

![The Guest Portal lists only items shared with the signed-in Google email](screen%20shots/guest-portal.png)

## Share a project as the owner

1. Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects) and select the right project. Review the name, description and titles on the board before sharing.
2. Choose **Share project**. Enter the reader’s Google account email and choose **Grant view access**.
3. Choose **Copy link** and send the link to that person. The project view shows the project name and description, board names, columns and card titles. Card details, prompts, conversations, documents and files stay private through this link.
4. If the reader also needs a guide or files, share [documentation](08-knowledge.md) or a [Drive folder](09-files.md) separately. Leave **People** unchanged for a guest.

## Check or stop guest access

1. Open [Access → Guest Portal](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=guest). Each row is one permission. Match the reader’s email and the item.
2. Choose **Revoke** and confirm. To change ZIP permission, revoke the old documentation link and create a new one.
3. If you want to stop all access, check the other rows for the same email. A parent folder also covers its subfolders. Existing workspace membership gives separate permissions. Files already saved by a reader stay on their computer.

![The owner can copy a link or revoke each guest permission](screen%20shots/guest-links.png)

## Review access

1. Open [Access](https://phd-engineer-322707862847.asia-south1.run.app/access). In **Browser sessions**, find your current browser before signing out any others.
2. If you left your account open elsewhere, choose **Sign out everywhere else** and confirm. The browser you are using stays signed in.
3. Check **Devices** separately. Find the old computer by its name and last activity. Revoke its access if it should no longer connect. A disconnected computer will need to sign in again.
4. Open **Connected apps**. Choose **Disconnect** for an app you no longer use and confirm the name.
5. Check **Tokens** for access keys you created yourself. Revoke unused keys. Any program using one will stop connecting until you set it up again.

Signing out browsers, disconnecting an app and revoking a device are separate actions. If you lose a computer, check all three. Review **Audit** for unfamiliar activity if that tab is available.

## Pause just one computer

1. Open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices) or **Knowledge → Docs** in the project. Check the computer name and folder carefully.
2. Choose **Mark offline**. The pause applies to that device across its projects. The local copies stay on the computer. Your other computers can keep working. Until you resume it, `phd` on that computer says **Device is offline. Resume it in Devices.** Signing in again does not help.
   Did the computer sign in with an access key? Then it needs `phd` 0.3.6 or newer: with an older one Claude there can still use the dashboard. A program that uses the key without `phd` is not paused at all. Revoke the key under **Access → Tokens** to stop it.
3. Choose **Resume device**. The computer catches up with its next Claude Code session. To do it at once, run `phd context sync` in the linked project folder.

Use **Remove** if you want to revoke access to a lost computer. A pause is reversible.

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

If that computer signed in with an access key, the key still works afterwards. Revoke it under **Tokens** when nothing else uses it.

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
| Workspace membership and sign-in methods | Access → People or Sign-in |

Some controls are only visible to the owner. If Google is your only way in, leave it enabled. Keep your current browser signed in while testing any change in a separate private window.

---

[← Previous](09-files.md)  ·  [Contents](README.md)  ·  [Next · Solve common problems →](11-help.md)
