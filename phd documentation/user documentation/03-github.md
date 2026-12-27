[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Use different GitHub accounts for different projects

You can save several GitHub accounts and select **one account per project**. You can reuse the same account on several projects. You still have a single dashboard sign-in.

Does one product have several services, each with its own account? [One product with several services](13-several-services.md) shows all steps, also for the Git sign-in on your computer.

| Example project | GitHub account | Repository |
| --- | --- | --- |
| My website | Personal | demo-personal/website |
| Office shop | Office | demo-work/shop |

A **repository** is where a project’s code lives on GitHub. A **pull request** asks to bring changes into that code. The account selected here handles dashboard pull requests, language lookups and branch checks. Your Mac keeps its own Git sign-in for sending or downloading code.

## Connect from a project without copying a token

**Local sync works without GitHub.** You need a Git repository and a signed-in PhD Engineer agent to sync documentation, context and device reports. GitHub login opens the dashboard. Connecting a repository is a separate choice.

1. As a workspace administrator, open **Projects**. Choose **New project** or open a project and select **Overview → Edit**.
2. Enter the main repository address, such as `https://github.com/demo-work/shop`, in **Repository**. Select **Connect GitHub**.
3. For a private repository, select **Include private repositories**. Review the permissions and choose **Authorize on GitHub**. Select the GitHub account that has access.
4. Check the selected username, then **Save** the project. The connection is saved in **Settings → Git credentials**. You can pick it again for other projects.
5. Open **Code → Git** and check the **Using** label. If the repository address is already there, you can also choose **Connect GitHub** on that tab, then confirm the account and address with **Use it**.

**Check permissions before you approve.** [GitHub OAuth](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) can grant read and write access across your public repositories and, if selected, private repositories. For narrower access, follow the token steps below. If you chose the wrong account, cancel the prompt and choose the correct one. An organization may require approval.

You can also start in [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git). Choose **Add account**, select **GitHub OAuth** under **Access method** and choose **Authorize on GitHub**. If the username is already saved, use the existing entry. To renew its permissions, follow the steps below.

## 1. Get a token for the first account

A token is a private pass that you can limit to selected repositories. Use the dashboard’s **Token** field only. Keep it out of messages, screenshots, notes and repository addresses.

1. Sign in to GitHub as your **Personal** account. Check the profile picture and username.
2. Open [Fine-grained personal access tokens](https://github.com/settings/personal-access-tokens) and choose **Generate new token**.
3. Name it something recognizable, such as `PhD dashboard personal`, and choose an expiry date.
4. Choose the owner of the repository under **Resource owner**. In **Repository access**, select **Only select repositories** and choose the ones this dashboard should access.
5. For private projects, choose **Contents → Read-only** for [branch checks](https://docs.github.com/en/rest/branches/branches#get-a-branch) and keep **Metadata → Read-only** for the [language report](https://docs.github.com/en/rest/repos/repos#list-repository-languages). Use **Pull requests → Read-only** to view requests. To open requests, use **Pull requests → Read and write**. Merging also needs **Contents → Read and write**. Leave unrelated permissions off. An organization can require approval.
6. Generate the token and copy it directly to the next step.

GitHub explains [how to create and revoke tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and [which permissions pull requests need](https://docs.github.com/en/rest/pulls/pulls).

## 2. Save and verify both accounts

1. As the workspace owner, open [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git) and choose **Add account**.
2. Enter `Personal` for **Name**. Choose **GitHub** for **Provider** and **Fine-grained token** for **Access method**.
3. Paste the token in **Token**. Choose **Check only**. Read the username in the message. If it is the wrong one, cancel and check which account is open on GitHub.
4. Choose **Check and save**. The list shows the verified username and a masked ending. The full saved token stays hidden.
5. Switch to the second account on GitHub. Repeat both sets of steps using a new token and the label `Office`.

**Check only** verifies who owns the token. Open the project’s Git tab to check access to a particular repository.

## 3. Choose the account for each project

1. Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects). Choose **New project** or open an existing project and select **Overview → Edit**.
2. Enter the repository’s main address in **Repository**, for example `https://github.com/demo-personal/website`. Replace the example with your own address. Avoid links to branches, files or issues. The separate **GitHub page** field is only a link.
3. When **GitHub account** appears, choose **Personal**. Check the username beside the label. If you used **Manage accounts in a new tab**, return to the form after saving the account.
4. Choose **Create project** or **Save**. Repeat with the other repository and **Office**.

![Two sample GitHub accounts available in the New project menu](screen%20shots/github-project.png)

**Check your result.** Open **Code → Git** for each project. Read **Using** above the pull requests. If there are none, look for **No open pull requests** and check that the page has no error message. [Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git) lists the projects below each account.

![The Office and Personal accounts each show the project that uses them](screen%20shots/github-accounts.png)

## Check a GitHub token and its expiry date

1. Open [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git). Find the account and look under **Projects** to confirm which projects use it.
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

## Replace an expired token or reconnect GitHub

You can do this after your old token has expired. You do not need the old token.

1. Open [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git) as an administrator.
2. Find the GitHub username. If it appears more than once, check **Projects** under each row. Choose **Update access** on the entry that lists the projects you want to keep connected.

![Update access next to the two saved GitHub accounts](screen%20shots/github-renew.png)

3. Choose the replacement under **Access method**. You can switch between a token and GitHub OAuth.

| Access method | What to do |
| --- | --- |
| Fine-grained token | Include every repository used by this row. Allow pull request access. Paste the replacement into **New token**. |
| Classic token | Paste the replacement from the same GitHub account into **New token**. |
| GitHub OAuth | Select **Include private repositories** if any linked project needs it. Choose **Reconnect with GitHub** and approve the same GitHub account in the popup. |

4. For either token type, choose **Check only** to test it without saving. Once it passes, choose **Check and update**. OAuth saves after successful authorization and verification.

![Updating a saved credential with a new fine-grained token](screen%20shots/github-token.png)

5. Open the project’s **Code → Git** tab. Check the username and pull requests. All projects previously assigned to this entry will use the new access. You can leave each project's settings as they were.

**If the check fails**, your saved entry stays unchanged. Confirm that you selected the correct GitHub account. Check the token’s repository list and permissions for each project on this row. If GitHub needs organization approval, wait for it before retrying.

Replacing a key in PhD Engineer does not revoke the old key on GitHub. If it is still active, check whether you use it elsewhere before revoking it.

## Switch or remove an account

- **Switch one project.** Open **Overview → Edit**, select a different account and **Save**. Recheck **Code → Git** before opening or merging a request. Other projects keep their choices.
- **Disconnect one project.** Choose **No account** and **Save**. If the menu says **Use server default**, clearing the assignment can use a server-wide token. Check **Using** afterward.
- **Wrong account or missing repository?** Check the username, repository owner, selected repositories, expiry date and any pending organization approval. Saving a token does not give it extra access.

## Connect a repository that is already on this computer

1. Open Terminal in the Git checkout. Run `git remote -v` and check the owner and repository. Keep the output private if it contains a token.
2. Run `phd link --project proj1`, replacing `proj1` with your dashboard project reference. The agent recognises a GitHub or GitLab remote and reports the repository’s address. If the project already points to a different repository, check the warning and keep the correct one in **Edit project**.
3. Open the project's **Code** tab. Check the repository link before using the account. The computer uses the account already assigned to this project for dashboard operations. If a private repository requires a new credential, select it as the workspace owner. An agent login alone cannot grant a new account access.

A working folder can change without a commit. Linking does not run a Git pull, commit your work or push code. Use your normal Git workflow to exchange source code.

---

[← Previous](02-board.md)  ·  [Contents](README.md)  ·  [Next · Upload a whole folder and use it as a skill →](04-skills.md)
