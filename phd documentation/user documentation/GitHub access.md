[Contents](README.md)  ·  [GitHub accounts](03-github.md)

# Check a GitHub token and its end date

A **token** is a password for programs, and it ends on the day that was chosen on GitHub. After that, the dashboard can no longer show your pull requests or look into private repositories. This page shows where you see that day and what each status means. Only an owner can open the list of accounts.

1. Open [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git).
2. Find the account. Below it, **Projects** names the projects that use it.
3. Read the date beside the status. It is in your local time.
4. Choose **Check status** to ask GitHub now.

![Two saved accounts, with the end date of one token and the link Check status](screen%20shots/account-status.webp)

**You should see** the words **Checked just now**.

| What you see | What to do |
| --- | --- |
| **Active** | Nothing. GitHub accepted the token at the last check |
| **Expires within … days** | [Renew the token](03-github.md#renew-a-token) before that day |
| **Expired** | The day is over. [Renew the token](03-github.md#renew-a-token) |
| **Invalid or revoked** | GitHub refused the token. Somebody deleted it there, or it belongs to another account. [Renew it](03-github.md#renew-a-token) |
| **Could not verify** | GitHub did not answer. Choose **Check status** again later |
| **No expiry reported** | GitHub gave no date, for example because the token never ends. There is no warning for it |

## The warning before a token ends

From 7 days before the end, a line at the top of every page warns the owner. Choose **Review Git credentials** in it to open the list above.

![The line at the top of a page says that a GitHub token ends within five days](screen%20shots/account-warning.webp)

The line goes away when the token is renewed. [GitHub accounts](03-github.md) has all other steps: how to get a token, save it, choose an account for a project and remove one.
