# Check a GitHub token and its expiry date

1. Open **Settings → Git credentials**. Find the account and look under **Projects** to confirm which projects use it.
2. Check the coloured status beside the account. Choose **Check status** to contact GitHub immediately. The time beside **Checked** shows how recently the dashboard verified access.
3. Look for the expiry date and time in your local time zone. Starting 7 days before a known deadline, a reminder appears across the owner’s dashboard. Select **Review Git credentials** to return here.
4. Choose **Update access** on that row to renew the connection. After you save, check the new date.

![GitHub access for two sample accounts, including a token that expires within five days](screen%20shots/github-expiry.png)

| What you see | What to do |
| --- | --- |
| Active | GitHub accepted the key at the last check. Make sure it covers the repositories you need. |
| Expires within a few days | Renew the key before the displayed time to keep access working. |
| Expired | The recorded deadline has passed. Choose **Update access**. |
| Invalid or revoked | Check that the key belongs to this account and renew access. |
| Could not verify | Try **Check status** later. A temporary connection problem can cause this message. |
| No expiry reported | GitHub provided no date. This can happen with OAuth or a token without a fixed expiry. There is no date for an advance reminder. |

## Renew access on the same account

1. In **Settings → Git credentials**, find the row that lists your project. Select **Update access**.
2. For a **Fine-grained token** or **Classic token**, paste the new key for the same GitHub account. Make sure it can read pull requests on all linked repositories. Select **Check only** to test it and **Check and update** to save it.
3. For **GitHub OAuth**, select **Reconnect with GitHub**. Authorize the same GitHub account in the popup. Include private repositories if needed.
4. Confirm that the status is **Active** and review the date. Open **Code → Git** in your project to check pull requests. If verification failed, the previous credential and project assignments stay in place.

Keep tokens private. Enter them only in the token field.
