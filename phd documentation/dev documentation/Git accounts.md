# Git accounts

Somebody with two GitHub accounts finds out after a push that it went out as the wrong one, and GitHub does not take that back. `phd` can tell before, because the login name that Git will use is known on the computer, and the account of the project is known to the dashboard.

The dashboard shows the difference for all services of a product in one place: [Table of services](Table%20of%20services.md).

`phd` handles **names**, never keys. It does not ask for one, and an address that holds one is not shown, changed, kept or sent.

## What decides the account of a push

| What stands in the settings of the folder | The account |
| --- | --- |
| `https://demo-work@github.com/…` | `demo-work`, whatever else is set |
| `https://github.com/…` with a `credential.….username` that fits | That name. Of several, the last one that fits wins: one can name a host, a port, a path or `*.example.com` |
| `https://github.com/…` and nothing else | Unknown. Git takes what a program on this computer has kept, or asks |
| `git@github.com:…`, or a name from `~/.ssh/config` | Unknown. The SSH key decides. `phd git account <login name>` shows the `https` address in which the login name decides. A second name such as `github.com-work` means something on this computer only, so it is read as `github.com` (`withoutAlias`) |
| `https://git@github.com/…`, also `token`, `oauth2`, `x-access-token` or an e-mail address in that place | Unknown. GitHub goes by the key that Git sends along, and these names say nothing about its account. `phd git account <login name>` puts the name there |
| `https://ghp_…@github.com/…`, `https://name:password@…` | Unknown. A key stands in the address |

`readAccount` in `the-phd-engineer/lib/gitAccount.mjs` does not work these rules out. It asks Git: `git remote get-url --push` for the address, because `insteadOf` can write it anew, and `git credential fill` for the name. Every helper that holds a key is switched off for that call. `test/gitAccount.test.mjs` compares each answer with the name that a real `git push` asks for.

A key can come in by three doors: the address of the remote, an `insteadOf` rule, and `branch.<name>.remote`. After `git push -u https://<key>@… main` that last setting holds the whole address in place of a remote's name. So `readAccount` hands on the name of a remote and never an address in its place.

An address can also be put together wrongly, such as `https:<key>@github.com/…`. An `@` behind the host is the sign of it. Nobody can say which part of it is a key, so nothing of it is told. `sanitizeRemote` in `lib/remoteUrl.mjs`, the gate for every address that is sent, follows the same rule, and cuts the user part at the last `@` before the path.

**Unknown is never a warning.** It is the usual state of a computer with one account.

Git does not open every repository. In a container the folder can belong to another user, or a file of settings is broken. Its answer is then the same as for a folder without one. `closedRepository` looks whether a `.git` stands there, so that nobody is told to make a second repository on top. `git status` says the reason. The other commands that need a repository ask the same (`requireGit`). Until 28 Dec 2026 they sent the person to `phd link`, which cannot help (#card1665).

## Which address of a folder counts

In a Frappe bench the address is almost never called `origin`: `bench get-app` calls it `upstream`, and `bench new-app` leaves none.

1. The one that `git push` takes by itself: what the branch or `remote.pushDefault` says, the only one there is, or `origin`.
2. Where that leads nowhere on the web, the one that `phd git` reports: `origin`, `upstream`, then the first by name. With two addresses and no `origin`, `git push` stops. A person still wants to know which account the folder has.

With several addresses the command says which one it took. For the second case it adds the push that names it, such as `git push upstream`, and the word before a push stays silent, because Git does not go there by itself.

A folder can lie in a repository that leaves it out. `phd link --all` gives a bench such a repository. An app without a repository of its own then counts as having none, and the repository of the bench is not touched (`placeIn`).

`phd git account --all` finds its folders with `masterFolder` and `findServices` in `lib/services.mjs`, as `phd link --all` does. A person links a master folder first and looks at its accounts next, so both have to speak of the same services. The rules for what is left out are in [Linking a folder](Linking%20a%20folder.md). Of a bench in the folder of a product it shows the apps of one's own, such as `shop-bench/apps/shop_api`, because each has an account of its own. The bench itself has a line only when its own repository has an address.

## A folder without an address

`phd git account <login name>` saves the name and the e-mail address and lists three steps: make an empty repository on GitHub, `git remote add`, `git push -u`. The repository is the one that the dashboard has for this very folder, else `<login name>/<name of the folder>`. The branch is read and never assumed, because an app can be on `version-16`. When `origin` is taken by a folder on the disk, the new address gets another name. The command ends with 1, so that a push behind `&&` does not run.

**A repository inside a linked folder can be new, and not linked on this computer yet.** `.phd.json` is looked for upwards, so a new service finds the one of its master folder, and a new app the one of its bench. Their choice is not its own (`own` and `around` in `ofProject`): taken for it, a new service was told to go into the repository of the master folder. The last line says how it gets a project: `phd link --all` in the folder around it, or `phd git` for an app of a bench. In a bench inside a master folder that is not linked itself, it is `phd link --all` in the bench, because the master folder leaves a bench out.

**A home folder never gets these steps** (`wholeHome` in `lib/services.mjs`). Some people keep their settings files in Git, so the home folder is a repository. The three steps would then put everything on GitHub. One that has an address already takes its account as every other folder does.

**A bench itself never gets them either.** The dashboard has the repository of the project app for a bench, so the steps sent the whole bench there. The command says that each app has an account of its own. In a folder of a bench that is no app, such as `apps` or `sites`, it says the same and does not name `git init`. A bench whose own repository has an address takes its account as every other folder does.

**A `.phd.json` in such a folder can say the same wrong thing.** `phd link` up to 0.3.6 wrote the project of the folder around it into a new service or app. So a link that names the project of the folder above does not make the choice its own, unless both are working copies of one repository (`commonGitDir`). For an app, `benchScope` in `lib/project.mjs` decides, as it does for the memory: the account chosen for the app counts in `phd git account`, `phd status`, the brief and the word before a push.

## Who keeps the password

phd never sees it. Git asks for it and hands it to the programs that `credential.helper` names. Three things can be the case, and `whyAskedAgain` tells them apart. It reads the names of the programs in Git's order, where an empty one takes away those before it, and starts none.

| What Git has for this address | What happens | What the command shows |
| --- | --- | --- |
| Keychain on a Mac, or another program that keeps it | Git asks once | Nothing |
| No program, as often on Linux | Git asks at every push, and Claude, who cannot answer, cannot push | `git config credential.helper "cache --timeout=36000"`: in memory, for ten hours |
| Only `gh`, the program of GitHub. `gh auth login` puts it in the place of Keychain | It answers for the account that is active in it. It does not keep the token of another one, so Git asks at every push | On a Mac `git config credential.helper osxkeychain`, on Windows `manager`, else the line above. `gh` goes on answering for its own account |

Each of these lines counts for this repository only. It is shown also when the account was right already: `bench get-app` on a second computer writes the login name into the address, and nobody keeps the password there.

**GitHub goes by the token, not by the name in front of it.** A token that was made while the browser was signed in as the other account sends the push out as the other account, whatever stands in the address. So the command says as whom to sign in, and whose repository to choose under **Resource owner** when it belongs to somebody else. A company that the account belongs to is in that list. Another person who shares a repository is not, and then GitHub takes only a classic token.

## What phd git account sets

- The login name goes into the address when one stands there already, else into `credential.https://<host>.username`.
- `--name` and `--email` go into `user.name` and `user.email`.
- All of it goes into the settings of this repository. Its other working copies (`git worktree`) share them. A setting that one working copy has for itself is changed there.
- What the command shows to copy goes through `spoken()`, because an address can come from a repository that somebody else wrote, and a shell would run a `$(…)` in it.
- Afterwards Git is asked again. When a later setting still wins, the command says so and does not claim to be done.

The general settings of the person are never written.

## The apps of a bench

The dashboard answers for the project and for each app of your own that a computer has sent (`GET /api/agent/accounts`). The answer also names the project app of a bench, see [Linking a folder](Linking%20a%20folder.md), "A bench reports itself". An app that is missing in that list is new, and nothing is chosen for it yet (`chosenFor`). The repository of the project is the one of another app. Until 28 Dec 2026 `phd git account <login name>` offered it to every new app of a linked bench, and whoever followed the steps sent the new app to the wrong place (#card1609).

## The word before a push

1. **At the start of a session** the brief carries the chosen account and its repository (`project.gitAccount`, `project.gitRepository`). When this folder would push to that repository as somebody else, one line tells Claude, with the command that sets it right.
2. **Before Claude runs `git push`** the `PreToolUse` hook compares the two again, and Claude Code asks the person. The question names both accounts.
3. `phd status` and `phd doctor` show the difference. The Git snapshot carries the login name for the dashboard.

Four rules keep it rare enough to be read, and out of the way:

- **The same repository only.** A push to a fork goes out as another account on purpose.
- **Nobody is asked in that moment.** The hook answers from `state.json`. A worker brings the accounts of the project and of the services below its folder once a day at a session start, and at once when the brief says something new. After seven days without an answer they no longer count.
- **The brief comes first.** The line about the account gets the time that is left of the hook's four seconds. A slow Git costs the line, never the brief.
- **It has to know the folder.** `lib/pushCommand.mjs` reads `cd`, `git -C`, groups and quotes. A variable, or a command that changes the settings first, gives no answer.

A push that a person types is not stopped.

## Why the hook may ask although a hook must never get in the way

The other hooks print context, or nothing. This one stops a command of Claude until a person answers. Three things allow that:

- A push cannot be taken back, and the question costs one key.
- It is registered with `if: "Bash(git *push*)"`, so no other command waits. The pattern is wider than `git push *`, which misses `git -C folder push`, and one entry takes one pattern. The hook decides what a push is.
- Whatever goes wrong, it prints nothing and leaves with 0. The push goes on.

Claude Code knows `if` since 2.1.85. The question comes in every permission mode that was tried with 2.1.357: the usual one, **auto**, **accept edits** and `--dangerously-skip-permissions`. In `claude -p`, where nobody can answer, the push is refused and Claude reads the reason.
