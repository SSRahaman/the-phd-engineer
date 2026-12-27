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
| `git@github.com:…`, or a name from `~/.ssh/config` | Unknown. The SSH key decides |
| `https://ghp_…@github.com/…`, `https://name:password@…` | Unknown. A key stands in the address |

`readAccount` in `the-phd-engineer/lib/gitAccount.mjs` does not work these rules out. It asks Git: `git remote get-url --push` for the address, because `insteadOf` can write it anew, and `git credential fill` for the name. Every helper that holds a key is switched off for that call. `test/gitAccount.test.mjs` compares each answer with the name that a real `git push` asks for.

A key can come in by three doors: the address of the remote, an `insteadOf` rule, and `branch.<name>.remote`. After `git push -u https://<key>@… main` that last setting holds the whole address in place of a remote's name. So `readAccount` hands on the name of a remote and never an address in its place.

An address can also be put together wrongly, such as `https:<key>@github.com/…`. An `@` behind the host is the sign of it. Nobody can say which part of it is a key, so nothing of it is told. `sanitizeRemote` in `lib/remoteUrl.mjs`, the gate for every address that is sent, follows the same rule, and cuts the user part at the last `@` before the path.

**Unknown is never a warning.** It is the usual state of a computer with one account.

## Which address of a folder counts

In a Frappe bench the address is almost never called `origin`: `bench get-app` calls it `upstream`, and `bench new-app` leaves none.

1. The one that `git push` takes by itself: what the branch or `remote.pushDefault` says, the only one there is, or `origin`.
2. Where that leads nowhere on the web, the one that `phd git` reports: `origin`, `upstream`, then the first by name. With two addresses and no `origin`, `git push` stops. A person still wants to know which account the folder has.

With several addresses the command says which one it took. For the second case it adds the push that names it, such as `git push upstream`, and the word before a push stays silent, because Git does not go there by itself.

A folder can lie in a repository that leaves it out. `phd link --all` gives a bench such a repository. An app without a repository of its own then counts as having none, and the repository of the bench is not touched (`placeIn`).

`phd git account --all` finds its folders with `masterFolder` and `findServices` in `lib/services.mjs`, as `phd link --all` does. A person links a master folder first and looks at its accounts next, so both have to speak of the same services. The rules for what is left out are in [Linking a folder](Linking%20a%20folder.md).

## A folder without an address

`phd git account <login name>` saves the name and the e-mail address and lists three steps: make an empty repository on GitHub, `git remote add`, `git push -u`. The repository is the one that the dashboard has for the project, else `<login name>/<name of the folder>`. The branch is read and never assumed, because an app can be on `version-16`. When `origin` is taken by a folder on the disk, the new address gets another name. The command ends with 1, so that a push behind `&&` does not run.

## Who keeps the password

phd never sees it. Git asks for it and hands it to a program (`credential.helper`). On a Mac that is Keychain. Git on Linux often has none, and then it asks at every push, and Claude, who cannot answer, cannot push. `keepsPasswords` asks Git only whether a program is named for this address, and starts none. Without one the command shows how Git can keep the password in memory, for this repository: `git config credential.helper "cache --timeout=36000"`.

## What phd git account sets

- The login name goes into the address when one stands there already, else into `credential.https://<host>.username`.
- `--name` and `--email` go into `user.name` and `user.email`.
- All of it goes into the settings of this repository. Its other working copies (`git worktree`) share them. A setting that one working copy has for itself is changed there.
- What the command shows to copy goes through `spoken()`, because an address can come from a repository that somebody else wrote, and a shell would run a `$(…)` in it.
- Afterwards Git is asked again. When a later setting still wins, the command says so and does not claim to be done.

The general settings of the person are never written.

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

Claude Code knows `if` since 2.1.85. In `claude -p`, where nobody can answer, the push is refused and Claude reads the reason.
