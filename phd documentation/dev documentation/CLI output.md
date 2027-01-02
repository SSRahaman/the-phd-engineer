# Short command output

Agent 0.3.2 handles `EPIPE` on stdout in `bin/cli.mjs` for human commands. A downstream reader such as `head` may close the pipe while Node drains queued writes. Let the command finish so cleanup and any existing failure code survive. Other output errors use the redacting stderr logger and set a failure code. Hook and MCP streams have their own lifecycle.

## Where a line goes

| Stream | What | Example |
| --- | --- | --- |
| stdout | The result, for a person, a script or Claude | The copy that `phd context show` prints, the list of files a sync did not finish |
| stderr | Progress (only in a terminal), warnings and errors | `This is the copy on this computer, from 3 h ago.` |
| stderr | With `phd sessions open … -- -p`, everything that `phd` itself says. stdout then holds only Claude's answer, for the script that asked | `✓ It went on at Home Mac, and the newest part is here now` |

Some results have two forms. A person at a terminal gets one they can read, and a script or Claude gets everything:

- `phd context show` prints JSON. It begins with `asOf`, the time of the last check, so a reader that keeps only stdout knows the age as well. In a terminal it is a text with the rules, the cards, the notes and the log (`readableCopy` in `lib/offlineBrief.mjs`, #card1665). `--json` gives the data there too.
- A list of files that need a decision ends after ten lines in a terminal and says how many more there are.

## A run that could not finish

It ends with exit code 1, says what is done, and names what is not (#card1410):

```text
  Not done (6)
    dev documentation/page 4.md
    …
    The next run goes on from here.
  ✗ The dashboard stopped answering after 6 of 12 files. Done: 6 uploaded
    fix: check your connection, then run the same command again. Finished files are not sent twice
```

A person who stops a run gets `○`, not `✗`, and exit code 130, as after Ctrl+C in any other program. So `phd link && phd index` does not go on.

- **During a sync or a run of `phd link --all`,** the line says how far it got.
- **At a question,** Ctrl+C and Ctrl+D end the command with “Nothing was changed.”, on stderr (#card1675). `phd skills sync a b` can have done `a` by then, so it names the skill that was not changed. Never take one of the two keys for an answer: as Return they once carried out a whole plan. `ask` in `lib/commands/context.mjs` is the only place that asks, and a test holds that. Before, `phd login` showed a warning of Node about its own code, with exit code 13, and the other commands ended in three different ways.

Never write "failed" for a request whose answer is missing: the dashboard may have carried it out. `ApiError.neverLeft` says when it surely has not.

## What a report leaves out

The dashboard refuses a text that is too long. What a computer reports by itself is not refused, because the project would then have no report at all. So the other half of the rule holds here: **whoever asked for the report reads what is not in it, and why** (#card1797). The rest is sent, and the exit code stays 0. The hooks send the same reports and say nothing.

| Command | Says | Made in |
| --- | --- | --- |
| `phd docs sync`, `phd docs status` | The first five files that are never sent, and how many more: a page without `.md`, a picture in the wrong folder, a name with `?` ([more](Documentation%20sync.md#files-that-are-never-sent)) | `scan` in `lib/documentation.mjs`, `sayLeftOut` in `lib/commands/docs.mjs` |
| `phd sync` | Which file of Claude was sent without its end (200,000 characters) or without its text (6 MB for all). “400 of 404 files were sent”, with how many memory files and skills are missing: memory goes first, then the skills of the projects, then one’s own. A file that is not whole says so in its `description` too, for who reads it in the dashboard | `report` in `lib/claudeFiles.mjs` |
| `phd index`, and `leftOut` in the answer of Claude’s tool `phd_index_project` | The entries of `.phd-features.json` that have no name or no list `dirs`. The line of a mistake, because one comma too many hides all features of that file | `declared` in `lib/index/features.mjs` |
| | “The index names 500 of 812 documents, 24 of 31 features, 60 of 143 folders in src/made and nothing of 5 folders deeper than 12 levels”: every limit that was reached, in one line, because generated code reaches two of them in many projects | `walkProject` and `deriveFeatures` count (`found`), `capped` in `lib/index/build.mjs` says it. The numbers are in `lib/index/README.md` |
| | “The list of this bench names 80 of 82 apps, 80 of 83 folders of sales_app and 100 of 102 sites” | `scanBench` counts, `benchCapped` in `lib/push.mjs` says it |
| | An index over 7 MB keeps two levels of folders, because the dashboard reads 8 MB at once. An app that is a link is not walked | `fitting` and `linkedApp` in `lib/push.mjs` |
| `phd git`, and `leftOut` in the answer of `phd_git_sync` | “40 of 45 apps were sent”, with the names of the others. The project app is always among the 40 | `projectRepos` in `lib/git.mjs`, `pushGit` in `lib/push.mjs` |
| `phd link --all`, and `phd link` for the apps | The same sentences, below the folder they are about. With `--all` one line for each folder: the first sentence, and “2 more: phd index in this folder names them”. The plan of a bench has a sentence of its own: “80 of 91 apps are named” (`cutShort`) | `carryOut` in `lib/commands/linkAll.mjs`, `tieFolder` in `lib/commands/link.mjs` |

## Tests

Run `node --test test/cli.test.mjs` from the agent directory. The test closes a real child process pipe and then checks full output with a second reader. The words of a run that breaks off are in `test/documentation-size.test.mjs` and `test/bad-line.test.mjs`, and the two keys at every question in `test/questions.test.mjs`. What `phd index` leaves out is in `test/js-py-index.test.mjs`, `test/rust-index.test.mjs` and `test/mcp.test.mjs`, what `phd link --all` says of it in `test/linkAll.test.mjs`, a bench with more than 40 apps in `test/bench-index.test.mjs`, the files that are never sent are in `test/documentation-size.test.mjs`, and the report of the files of Claude is in `test/sync.test.mjs`.
