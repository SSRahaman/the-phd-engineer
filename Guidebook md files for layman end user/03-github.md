[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Use different GitHub accounts for different projects

You can save several GitHub accounts and select **one account per project**. You can reuse the same account on several projects. You still have a single dashboard sign-in.

| Example project | GitHub account | Repository |
| --- | --- | --- |
| My website | Personal | demo-personal/website |
| Office shop | Office | demo-work/shop |

A **repository** is where a project’s code lives on GitHub. A **pull request** asks to bring changes into that code. The account selected here handles dashboard pull requests, language lookups and branch checks. Your Mac keeps its own Git sign-in for sending or downloading code.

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
2. Enter `Personal` for **Name**. Choose **GitHub** for **Provider** and **Fine-grained token** for **Token type**.
3. Paste the token in **Token**. Choose **Check only**. Read the username in the message. If it is the wrong one, cancel and check which account is open on GitHub.
4. Choose **Check and save**. The list shows the verified username and a masked ending. The full saved token stays hidden.
5. Switch to the second account on GitHub. Repeat both sets of steps using a new token and the label `Office`.

**Check only** verifies who owns the token. Open the project’s Git tab to check access to a particular repository.

## 3. Choose the account for each project

1. Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects). Choose **New project** or open an existing project and select **Overview → Edit**.
2. Enter the repository’s main address in **Repository**, for example `https://github.com/demo-personal/website`. Replace the example with your own address. Avoid links to branches, files or issues. The separate **GitHub page** field is only a link.
3. When **GitHub account** appears, choose **Personal**. Check the username beside the label. If you used **Manage accounts in a new tab**, return to the form after saving the account.
4. Choose **Create project** or **Save**. Repeat with the other repository and **Office**.

![Two sample GitHub accounts available in the New project menu](images/github-project.png)

**Check your result.** Open **Code → Git** for each project. Read **Using** above the pull requests. If there are none, look for **No open pull requests** and check that the page has no error message. [Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git) lists the projects below each account.

![The Office and Personal accounts each show the project that uses them](images/github-accounts.png)

## Switch or remove an account

- **Switch one project.** Open **Overview → Edit**, select a different account and **Save**. Recheck **Code → Git** before opening or merging a request. Other projects keep their choices.
- **Disconnect one project.** Choose **No account** and **Save**. If the menu says **Use server default**, clearing the assignment can use a server-wide token. Check **Using** afterward.
- **Replace an expiring token.** Add the replacement with a new label, switch each affected project and test access. When the old entry has no projects left, use its trash icon in Settings. Revoke the old token in GitHub separately.
- **Wrong account or missing repository?** Check the username, repository owner, selected repositories, expiry date and any pending organization approval. Saving a token does not give it extra access.

---

[← Previous](02-board.md)  ·  [Contents](README.md)  ·  [Next · Upload a whole folder and use it as a skill →](04-skills.md)
