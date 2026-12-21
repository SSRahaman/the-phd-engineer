[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Manage sign-ins, connected devices and settings

If you use this workspace alone, you can leave **People** as it is. Each computer signs in to the same workspace. You can also assign [different GitHub accounts](03-github.md) to projects without creating more dashboard users.

## Review access

1. Open [Access](https://phd-engineer-322707862847.asia-south1.run.app/access). In **Browser sessions**, find your current browser before signing out any others.
2. If you left your account open elsewhere, choose **Sign out everywhere else** and confirm. The browser you are using stays signed in.
3. Check **Devices** separately. Find the old computer by its name and last activity. Revoke its access if it should no longer connect. A disconnected computer will need to sign in again.
4. Open **Connected apps**. Choose **Disconnect** for an app you no longer use and confirm the name.
5. Check **Tokens** for access keys you created yourself. Revoke unused keys. Any program using one will stop connecting until you set it up again.

Signing out browsers, disconnecting an app and revoking a device are separate actions. If you lose a computer, check all three. Review **Audit** for unfamiliar activity if that tab is available.

## Stop automatic updates on a computer you still have

Close any active Claude Code session first. In Terminal on that computer, run the following command to remove the integration’s hooks and MCP registration.

```sh
phd setup --remove
```

To sign the agent out as well, run this separately.

```sh
phd logout
```

The installed skill files, project files and previously synced work remain. To reconnect, return to [Connect a computer](05-connect-mac.md).

## Know where to change a setting

| What you need | Where to look |
| --- | --- |
| Appearance | Settings → General |
| Personal and work GitHub accounts | Settings → Git credentials |
| File cleanup | Settings → Files |
| Cloud service checks | Settings → Cloud |
| Shared resources and short forms | Settings → Resources or Abbreviations |
| Your dashboard password | Access → Password |
| Workspace membership and sign-in methods | Access → People or Sign-in |

Some controls are only visible to the owner. If Google is your only way in, leave it enabled. Keep your current browser signed in while testing any change in a separate private window.

---

[← Previous](09-files.md)  ·  [Contents](README.md)  ·  [Next · Solve common problems →](11-help.md)
