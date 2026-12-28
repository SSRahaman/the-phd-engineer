# Documentation sync

`phd context sync` and `phd docs sync` are the same command. It compares the `phd documentation` folder of a checkout with the pages in the dashboard, moves what changed in each direction, and saves the project context. Claude's hooks and background sync call the same function.

| Part | File |
| --- | --- |
| Compare, send, download, finish | `the-phd-engineer/lib/documentation.mjs` |
| What a person sees while it runs | `the-phd-engineer/lib/progress.mjs` |
| The command, its result and Ctrl+C | `the-phd-engineer/lib/commands/docs.mjs` |
| Background sync: who switches it on, how it starts and ends | `the-phd-engineer/lib/receiver.mjs` |
| The saved copy, when a session starts without the dashboard | `the-phd-engineer/lib/offlineBrief.mjs` |
| The server's side | `src/app/api/projects/[id]/docs/sync/route.ts`, `src/lib/docs/projectSync.ts` |

## Who asks, and when

| Who | When | Direction |
| --- | --- | --- |
| A person | `phd context sync` | Both |
| A Claude Code session | Once when it starts, and once when it ends | Downloads |
| | After each answer of Claude | Both |
| Background sync, **off** unless a person switched it on | Every minute, also while nobody works | Downloads |

A session in a second working copy (`git worktree`) neither sends nor downloads pages ([below](#which-folder-of-a-computer-stands-for-the-project)).

**Only `phd context start` switches background sync on** (#card1407, agent 0.3.6). The choice is in `docs-watch.json` in the config folder, and only `phd context start` and `phd context stop` write it. Before, signing in, linking a folder, `phd setup` and every session start ran it wherever nobody had switched it off. So each linked computer asked about its whole projects once a minute, day and night.

**An update from an older agent** (`endUnaskedSync`): a computer with a note keeps what the person chose. One without a note is switched off and told so once, with the command that switches it on. The old process ends within seconds, because it looks at the note every 5 seconds. A background process that a person wanted goes on, with the old code until the computer restarts.

`phd status`, `phd doctor` and **Devices** say whether it is on. The check at the start of a session runs in a process of its own, so nobody waits for it.

## How one run goes

1. Ask the dashboard for its list of pages with their hashes, and the project context.
2. Read and hash every file here. A file over the limit is set aside and named. It does not stop the run. So is a file that is never sent ([below](#files-that-are-never-sent)).
3. Compare three versions of each file: here, the dashboard, and the last one both had (the journal, `versions.json`). `compare()` changes nothing. It returns what to download, what to send, and what a person has to decide.
4. Move the files. Each finished one is reported to `onProgress`.
5. Ask for the list again if anything moved, check both copies, save the context, and report to **Knowledge → Docs**.

| | Run by a person | Hooks and background |
| --- | --- | --- |
| Files at one time | 4 | 1 |
| Attempts for each request | 5, waiting 2, 4, 8 and 16 seconds | 1 |
| Longest wait for one answer | 100 seconds | 20 or 30 seconds |
| Without any answer the whole run ends after | 100 seconds | 100 seconds |

The hook's worker is stopped after a fixed time, so it makes one attempt and leaves the rest to the next turn.

## Rules that keep both copies whole

- **It can stop at any moment.** A file is written beside its place and renamed, and Node runs a signal handler between two steps, never inside one. The dashboard checks the hash of a page before it keeps it.
- **The next run needs no journal to go on.** Equal hashes mean equal files. The journal is therefore written about once a second and at the end. Writing it after each file would cost the square of the number of pages.
- **A lost answer is not a conflict.** If a page arrived and only the answer was lost, the second attempt gets a 409. After the run both sides are compared again, and a page that is now the same is counted as sent.
- **A dead connection ends the run.** After three files in a row without an answer, or 100 seconds without any (`SILENCE_MS`), it stops with exit code 1, says how many files are done and names the others. A dashboard that took requests and never answered used to hold it for eleven minutes (#card1410). Only silence counts, so a slow line and any number of files go on. The limit is under two minutes because Claude's shell ends a command then, before it can say how far it got.
- **Progress goes to stderr, and only to a terminal.** Scripts, pipes and Claude read stdout, which holds the result and every name.

## Files that are never sent

The dashboard takes pages (`.md`) from the two folders and pictures from `user documentation/screen shots`. Everything else stays on the computer, and before 28 Dec 2026 nobody was told (#card1797). Now a sync by hand and `phd docs status` name the first five with the reason, and how many more there are:

```text
  Not sent to the dashboard (6)
    dev documentation/flow.png — a picture belongs in user documentation/screen shots
    dev documentation/notes.txt — a page needs a name that ends in .md
    dev documentation/what next?.md — a name cannot have ?
    old/ — only dev documentation and user documentation are sent
    user documentation/screen shots/list.md — only pictures are sent from screen shots: .png, .jpg, .gif or .webp
    and 1 more
    Rename or move a file to send it.
```

- **It is nothing to decide.** The result stays **Synced**, and the exit code stays 0.
- **The hooks and background sync say nothing.** They run after every answer, and the same lines each time would be noise.
- **Five for a script too.** An exported website in the folder has thousands of such files.
- **Hidden files and `node_modules` are not named.** Nobody expects them in the dashboard.
- `scan()` in `lib/documentation.mjs` collects them (`leftOut`), and `whyNotSent()` has the words. A new rule in `allowed()` needs its words there.

## Which folder of a computer stands for the project

The dashboard keeps one folder of each computer for a project, and it takes pages only from that one. The first session in another clone with the same `.phd.json` takes the place, and **between two clones a person decides**, with `phd link` in the right one.

### Work in a worktree reaches the dashboard after the merge

Claude Code makes a second working copy (`git worktree`) by itself, for one branch. What is made there belongs to the project once the branch is merged. So the repository's own folder keeps the place (`placeOf` in `lib/project.mjs`, #card1674).

| A session in a worktree | |
| --- | --- |
| Has as in every folder | Its conversation stored with the project, the brief with the rules, the digest with each prompt, a look at the skills |
| Gets from Git | `.phd/SOP.md`, as the branch has it |
| Leaves to the repository's own folder | The folder in **Devices**, the pages, the state of Git, what a Frappe app offers. The code index and the list of a bench have a rule of their own (`speaker` in `lib/upkeep.mjs`) |

- **After the merge** the next answer of Claude in the repository's own folder sends the pages. Who has no session there runs `phd docs sync` in it.
- **No page comes down into a worktree either.** It would be a change that nobody made there, and the merge could stop at it. New pages come to the repository's own folder, and Git brings them to the branches.
- **`phd` does not write `.phd/SOP.md` there** (#card1717). Up to agent 0.3.7 it did. When a rule had changed, Claude committed the file with its own work, and the merge stopped at the one that `phd` had written in the repository's own folder. The brief brings the rules at every start. When the file in the folder says something else, one sentence behind the brief tells Claude that the steps in it count (`otherSop` in `lib/sop.mjs`). Without the dashboard the brief names the file of the repository's own folder.
- **Claude reads it once**, in one sentence behind the brief, also behind the copy of it when the dashboard does not answer. In a worktree of an app that is a part of a bench the sentence is left out: the pages of a bench are written in the bench.
- **On a new computer** Devices hears of the repository's own folder, also when the first session runs in a worktree. A worktree is not kept in `links` of `state.json`, so its `.claude` files do not count as those of the project.
- **The own folder is found without Git** wherever `.git` is a folder (`ownFolder` in `lib/git.mjs`). In a worktree Git is asked three times, beside the request for the brief and never before it: a slow Git costs a session the sentence about the worktree, not the brief and not the one about older rules. A submodule has its Git folder in the repository around it, so its own folder is read from there.
- **The code index of the own folder holds nothing of a worktree in it** (`isSecondCopy` in `lib/index/walk.mjs`). `claude --worktree` makes them in `.claude/worktrees`, so each one was in the index as well, with files and libraries of a branch that nobody had merged. A worktree of a repository somewhere else stays in it: an app of a bench can be one.
- **Beside its app in `apps` of a bench** a worktree is not one more app: neither in the list of the bench, nor in its Git report, nor in what its apps offer (`appsAmong` in `lib/index/frappe.mjs`, #card1717). A session in `apps/hr_fix`, a worktree of `hr_tools`, works on `hr_tools` (`appOf` there, used by `benchScope`): it hears that app's rules, cards and memory, and the question before a push knows its account. By the name of the folder it was in an app `hr_fix`, and what Claude wrote down for that one stood on no page.
- **A worktree stands for itself, as before,** when its repository has no folder of its own (a bare one), or when that folder is not linked to the same project.
- **The worktrees of a bare repository are like clones of it.** The first session in a new one takes the place, also from one in which somebody ran `phd link`, and its pages go up before the merge. `phd link` in the right one gives the place back, until the next new worktree. #card1717 left it so. To keep the place, `placeOf`, the sentence in the brief, `takesBack` and `heirOf` would each have to know which worktrees share a bare repository, and a computer that knows several of them already would need a rule of its own.

### Who gets the place back

- **A worktree in which somebody ran `phd link` has the place**, because some people work in one for good. `tieFolder` notes it (`byHand` in `state.json`), a session does not. The last `phd link` counts: in another folder of the project it ends the note. `phd link --unlink` in the worktree ends it too, and the repository's own folder has the place again. In a worktree that never had the place it changes nothing about it. Until 28 Dec 2026 both left the project without a folder on this computer when the worktree lay beside the repository, and the dashboard refused every page from there.
- **The repository's own folder takes the place back from a worktree** in which nobody did that, at its next run, by hand or from a hook (`takesBack` in `lib/documentation.mjs`, #card1665). Up to agent 0.3.7 the first session in a worktree took it.
- **Background sync leaves such a worktree alone** and forgets it (`receiveAll` in `lib/commands/docs.mjs`, #card1717). Before, it asked for it every minute, and pages came down into it. Where this computer knew only the worktree, the next session names the repository's own folder.
- **Any folder takes it once the other one is gone** from the disk.
- **`phd docs sync` in a worktree** says that the pages come from the repository's own folder, and to merge the branch first. `phd link` in a worktree inside that folder, where Claude Code makes them, says that there is nothing to do. It used to name `phd link --create`, and the next merge would have moved the whole repository to that new project.
- **`phd index` in a worktree** says the same about the code index, and so does Claude's tool `phd_index_project` (`pushIndex` in `lib/push.mjs`).
- **`phd git` and `phd sync` typed in a worktree** send what they find there: the branch for a pull request, and the conversations. The next answer in the repository's own folder sends its state of Git again. A pull request without `head` takes the branch of the newest report, so the description of `phd_git_create_pr` tells Claude to give it in a worktree.

A second computer that downloads a page before its `git pull` can still meet “… would be overwritten by merge”. `git add -A`, `git stash`, the pull and `git stash pop` go past it. Up to agent 0.3.7 the repository's own folder met it after each page that was written in a worktree.

### When `.phd/SOP.md` still stops a merge

In the repository's own folder `phd` writes the file when a rule changes, for Claude and for a colleague without `phd`. As long as nobody commits it, Git refuses a merge or a `git pull` that brings another version, also one with the same text. Such a version comes from a colleague or another computer that committed the new rules, from a branch in which agent 0.3.7 or older wrote it, or from a worktree with `phd link`.

- **The way out:** `git checkout -- .phd/SOP.md`, then the same command again. Nothing is lost, because the text is the dashboard's. The help page says so too.
- **`phd` leaves the file then as Git brought it**, until a rule changes. If it is older, the sentence behind the brief says which rules count.
- **Why it is not compared and written at every start:** a session on an older branch would then change a file that nobody touched, and the next `git switch` would stop at it.

## The copy on this computer

The last sync leaves the project context in `documentation/<key>/context.json` in the config folder. `phd context show` prints it (as a text in a terminal, [CLI output](CLI%20output.md)), and a session that starts while the dashboard does not answer begins with it ([Claude session sync](Claude%20session%20sync.md#a-session-that-starts-without-the-dashboard)).

- **Its age comes first**, as `asOf` and as a line for the person. It is the time of the last check that found it current, not of the last change: a check without news sets the file's time.
- **It goes with the sign-in that brought it.** `phd logout`, a new `phd login` and any request that is refused with 401 delete it, for every project (`forgetContexts`, called from `lib/client.mjs`). So every request with this computer's sign-in goes through `clientFor`. A copy that `phd` may not delete, as after `sudo phd`, stops nothing. `phd login` and `phd logout` name it. A sync that is still running at that moment looks at the end whether its sign-in is still there, and deletes its own copy when it is not.
- `versions.json` beside it stays. It holds paths and hashes, no text, and without it every page is a question after the next sign-in.

## Limits

| Limit | Value | Where |
| --- | --- | --- |
| A file | 5.5 MB | `FILE_LIMIT` in the agent. As base64 in JSON it must stay under `MAX_JSON_BODY`, 8,000,000 bytes, in `src/lib/auth/policy.ts` |
| A Markdown page | 100,000 characters | The sync route. The agent shows the server's sentence |

Before agent 0.3.4 the limit was 6 MB. A picture between 5.7 and 6 MB was sent and refused on every run, and one over 6 MB stopped the whole sync.

## What it costs

Firestore bills every page that a list returns.

- Saving a new page reads a handful of documents, whatever the size of the project. `pathTaken` looks for another page with the same path by its id, which is made from the path. It reads the pages only for a file named like a page written in the dashboard (`page-ID.md`). Before that, a first upload of 1,350 pages read about 900,000 of them.
- **Asking for the list loads no text.** Each page carries the fingerprint of its text (next section), and the server keeps the list of pages and the cards between two checks. Before 27 Dec 2026 each check loaded the text of every page, 19 MB on the largest project, to work the fingerprints out again (#card1369).
- **The project context is made anew for each check that asks for it** (`contextSnapshot`), because its version is worked out from everything in it. The project, its rules, its notes and its group are read once for all apps of a bench, and the apps side by side.
- **A computer loads the copy again only when its version is another one.** So nothing may be in it that changes by itself. A conversation is listed there with its title, its branch, its model and its computer, and without its last activity, its length and whether somebody works in it now (`listed` in `src/lib/projectContext.ts`). With those, every piece that a session sent made a new version, and each linked computer loaded the whole copy, up to 2 MB, at its next check (#card1568). A computer’s Git report comes after each turn as well, so it is listed with its day and without the time. A new conversation, a removed one, another commit, a rule or a card still gives a new version. So does a log entry, and each request that a person types is one.
- **RULE: leave such a field out of the copy, never only out of the version.** Every `phd` since 0.3.1 works the version out again from the copy it was sent. When the two do not fit, it says “Project context verification failed” and keeps the old copy.
- A run asks once, and once more if something moved.
- The rules for every other request are in [Database reads](Database%20reads.md).

Counted on a made-up project with 1,350 pages of 14 KB and 1,304 cards of 2 KB, nothing to send. The second row is the same project as a Frappe bench, with five apps of its own, a file tree of 12,000 folders, a group and three connections:

| | Before | Now, a server that has just started | Now, after that |
| --- | --- | --- | --- |
| A check | 2,980 rows, 22 MB | 2,936 rows, 3.5 MB | 287 rows, 0.05 MB |
| A check of the bench | 3,567 rows, 79 MB | 3,018 rows, 4.9 MB | 369 rows, 1.5 MB |
| Only the list of pages, without the context | 1,352 rows, 19 MB | 1,352 rows, 0.5 MB | 5 rows |

With 25 ms for each question to the database, a check of the bench went from 3.2 s to 0.6 s.

**What is left of a check** is the context: the project's sessions (up to 500 rows), what people wrote on its cards, the memory, the log, and the file tree of the project (up to 2 MB).

## The fingerprint of a page

The SHA-256 of a page's text is stored with the page (`content_hash`), together with the `updated_at` it was made for (`content_hash_at`). A picture needs none, its hash is in `image_hash`.

- **It counts only while the two times are the same.** A release that does not know the two columns gives the page a new `updated_at` when it saves, so the old fingerprint no longer counts. Two releases can therefore run side by side, and going back is safe.
- **Every save writes both,** in `createDoc` and `updateDoc` of `rowStore.ts`, the one place all saves go through, for every database.
- **A page without a valid one is read once and then remembered** (`listDocHashes`), 200 pages at a time. People who look at the same moment share that reading.
- **Storing it never changes `updated_at`,** because a sync compares that. When the page is saved at the same moment, the save wins: its time is newer, and the late fingerprint does not count.
- **A save is not refused because of it.** Firestore refuses a save when anything was written to the page meanwhile, also a fingerprint. So the driver sends a refused save again by itself, as long as the page's `updated_at` is still the one the save began with (`write` in `src/lib/store/firestore/rows.ts`). When someone has really changed the page, it is refused.
- **A text typed into the Firebase console** keeps its old fingerprint, so no sync sees the change unless you set a new `updated_at` as well. Even then it can take 12 hours ([Database reads](Database%20reads.md)). Edit pages in the dashboard.

The first check of a project after the release that brought this reads each text once. On a project of that size that is about 5,600 billed reads and 1,350 writes, one time. The checks in the minutes after it read the list of pages once more.

## Tests

From `the-phd-engineer`: `node --test test/documentation.test.mjs test/documentation-size.test.mjs test/worktree.test.mjs`. The second one runs 2,500 pages, a file over the limit, a dropped connection, a dead one, Ctrl+C on the real command, and the output in a pipe and in a terminal. The third one runs the hooks in worktrees: of a repository, an app, a bench, a service, a submodule and a bare repository. `test/background-sync.test.mjs` counts the questions of a computer where nobody works. `test/bad-line.test.mjs` plays a dashboard that answers late, breaks off or is gone.

From the dashboard: `node --import ./test/resolve-ts.mjs --test test/projectSync.test.ts`. It counts the page lists that saving a new page asks for, which must be none, and compares each answer of a check with one made from the texts of the pages. `test/docHashes.test.ts` plays saves, deletions and checks at the same moment on two servers.
