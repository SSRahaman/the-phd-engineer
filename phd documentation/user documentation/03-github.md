[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# GitHub accounts

The dashboard needs a **GitHub account** only to show pull requests and to look into private repositories. You can save several, for example one for work and one for your shop, and choose another one in each project. Your sign-in to the dashboard stays the same.

**You may not need this page.** Boards, notes, conversations and a linked folder on your computer work without a GitHub account.

| Word | What it means |
| --- | --- |
| **Repository** | The place where the code of a project lives, with every saved version |
| **Account** | The name you sign in to GitHub with |
| **Token** | A password for programs. It opens only what you allow, and it ends on a day you choose |
| **Pull request** | A proposed change that waits for approval on GitHub |

Only an owner of the workspace can save accounts and choose them. The dashboard has the same steps in short, under **Guide → Code and GitHub accounts**.

Does one product have several services, each with its own account? [Several services in one folder](13-several-services.md) shows all steps, also for Git on your computer.

## Get a token on GitHub

Do this once for each account.

1. Sign in to GitHub with the account that can open the repositories.
2. Open [Fine-grained tokens](https://github.com/settings/personal-access-tokens) there and choose **Generate new token**.
3. Write a name and choose the day when the token ends.
4. Under **Resource owner**, choose who the repositories belong to.
5. Under **Repository access**, choose **Only select repositories** and then the repositories you need. You can add more of them later.
6. Under **Permissions**, add **Contents** and **Pull requests** and give both **Read and write**.
7. Choose **Generate token** and copy it. GitHub shows it only once, so keep that page open until you have pasted it everywhere.

### Which rights does it need?

Step 6 allows everything that PhD Engineer can do. This table is for you if you want to allow less.

| You want to | Contents | Pull requests |
| --- | --- | --- |
| See pull requests here, and compare a computer with GitHub | Read-only | Read-only |
| Open a pull request here | Read-only | Read and write |
| Merge a pull request here | Read and write | Read-only |
| Send code from your computer | Read and write | Not needed |

GitHub adds **Metadata** with **Read-only** by itself. The page **Languages** needs it. Leave all other rights out. In an organization, one of its owners may have to approve the token before it works.

**Treat a token like a password.** Paste it only into the field **Token** here, and into Terminal when Git asks for a password. Never write it into a message, a note, a card or an address.

GitHub explains [how to make and remove tokens](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) and [which right each action needs](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens).

### If the owner is not in the list

In step 4, GitHub lists you and the organizations you are a member of. If somebody only invited you to a repository, its owner is missing there. The same happens when an organization does not allow this kind of token. You then need the older kind, a **classic token**. It opens every repository that your account can open, so let it end soon.

1. Open [Classic tokens](https://github.com/settings/tokens) on GitHub.
2. Choose **Generate new token**, then **Generate new token (classic)**.
3. Write a name under **Note** and choose the day under **Expiration**.
4. Tick **repo**.
5. Choose **Generate token** and copy it.

When you save the account, choose **Classic token** under **Access method**. All other steps stay the same.

## Save the account here

1. Open [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git) and choose **Add account**.
2. Write a **Name** that you know again, for example `Work`. Leave **GitHub** and **Fine-grained token** as they are.
3. Paste the token under **Token**.
4. Choose **Check and save**.

![The form for a new account, with its name, the token and the button Check and save](screen%20shots/add-account.webp)

**You should see** the account in the list, with its login name and the word **Active**. Of the token, only the last four letters stay visible.

**Check only** tells you whose token it is and saves nothing. If it names another account than you expect, you were signed in to GitHub with that one when you made the token.

For a second account, sign in to GitHub with it and do both parts again.

## Choose the account of a project

1. Open the project and choose **Edit** on **Overview**.
2. Look at **Repository**. The address of the project on GitHub belongs there, such as `https://github.com/demo-work/website`. A folder that you linked with `phd link` has sent its address already.
3. Choose the account under **GitHub account**.
4. Choose **Save**.

![The window Edit project, with the address of the repository and the account Work](screen%20shots/project-account.webp)

**You should see** the account in **Code → Git**: beside **Pull requests** stands **Using**, and then the account. A project without open pull requests says **No open pull requests**.

Write the main address of the repository, without a branch, a file or an issue behind it. The field **GitHub page** is only a link for people. In **New project**, the list of accounts appears as soon as the address stands under **Repository**.

To see whether a computer has the newest files, read [Check whether a computer is up to date with GitHub](06-work-with-claude.md#check-whether-a-computer-is-up-to-date-with-github).

## Connect GitHub without a token

If your dashboard is set up for it, the button **Connect GitHub** does the work of a token. You then sign in to GitHub in a small window.

**A token allows less.** GitHub gives this sign-in access to all your public repositories, to read and to change, and to the private ones too if you allow them. A token opens only the repositories you chose. GitHub explains [what it allows](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).

1. Open the project and choose **Edit** on **Overview**. Check the address under **Repository**.
2. Choose **Connect GitHub**.
3. For a private repository, tick **Include private repositories**.
4. Choose **Authorize on GitHub** and sign in with the account that can open the repository.
5. Check the login name, then choose **Save**.

**You should see** the account in **Settings → Git credentials** too, so you can choose it in other projects. The button also stands in **Code → Git**. There, **Use it** saves the account and the address together.

## Let a token open one more repository

A token opens only the repositories that you chose for it. One that you make later is not among them, and Git then says `Repository not found` or `403`.

1. Sign in to GitHub with the account of the token.
2. Open [Fine-grained tokens](https://github.com/settings/personal-access-tokens) there and choose the name of the token.
3. Choose **Edit**.
4. Under **Repository access**, choose **Only select repositories**. GitHub may have put the choice on **All repositories**.
5. Choose the new repository, and check that the old ones are still in the list.
6. Choose **Update token**.

**You should see** that `git push` works for the new repository too. The token itself stays the same, so you do not have to paste it again, neither here nor on your computer. A classic token opens all repositories of its account and needs none of this.

## Renew a token

The dashboard warns the owner 7 days before a token ends, if GitHub gave a date. [Check a GitHub token and its end date](GitHub%20access.md) shows where the date stands. You can renew a token after it has ended too.

1. Get a new token on GitHub, with the same account and for all repositories that your projects use.
2. In [Settings → Git credentials](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=git), choose **Update access** beside the account.
3. Paste it under **New token** and choose **Check and update**.

![Two saved accounts, one with a token that ends within five days](screen%20shots/account-renew.webp)

**You should see** the word **Active** and the new date. Your projects keep the account.

**On your computer**, Git has a token of its own. Run `git push` in a folder of this account in Terminal. If it says **Authentication failed**, run it once more, and paste the new token when Git asks for a password. The other folders with this account then use it too.

**For an account without a token**, choose **GitHub OAuth** under **Access method**, then **Reconnect with GitHub**, and sign in with the same account.

The old token keeps working until its last day. If nothing else uses it, delete it on GitHub.

## Choose another account, or remove one

- **Another account for one project.** Open **Overview → Edit**, choose it under **GitHub account** and choose **Save**. Other projects keep theirs.
- **No account for one project.** Choose **No account** there. If the list says **Use server default** instead, the server has a token of its own, and the project then uses that one.
- **Remove an account.** In **Settings → Git credentials**, choose the bin beside the account, then **Remove**. The projects that used it have no account then. Delete the token on GitHub too, because removing it here does not end it there.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| **GitHub could not verify this account** | The token was not pasted whole, or it has ended. Copy it again, or make a new one |
| **This is a different GitHub account** | The new token belongs to another account. Sign in to GitHub with the login name that stands in the row. Nothing was changed |
| **GitHub could not read pull requests for** a repository, when you renew a token | The new token does not open that repository, or it lacks the right **Pull requests**. Change it on GitHub and choose **Check and update** again. Until then, the old token stays saved |
| An account **is already saved** | It is in the list already. Choose **Update access** beside it |
| **Only an admin can manage Git credentials** | You are a member. Ask an owner to save the account |
| No field **GitHub account** in the project | **Repository** is empty, or no address on GitHub or GitLab |
| No pull requests, although there are some | Compare the address, the repositories of the token and its rights. An organization may still have to approve it |

---

[← Previous](02-board.md)  ·  [Contents](README.md)  ·  [Next · Upload a whole folder and use it as a skill →](04-skills.md)
