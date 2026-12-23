# Client-first: a copy on the computer that syncs later

Status: **checked, nothing built** (24 Dec 2026, #card1367). The question was the owner's: keep everything in a
SQLite file on each computer, read from it, sync every 5 minutes, write to both at once, and go on working when the
line is slow or gone. Is that production grade?

## The answer

The direction is right. The design as described is not production grade, and most of its gain is available for less.

| Where | Verdict | Why |
|---|---|---|
| **The dashboard's pages** | **No.** Do not build it | A web page cannot open a SQLite file on the computer. It would need a second copy inside the browser, with its own sync, its own clean-up after sign-out and its own trouble after each release |
| **The `phd` command** | **Yes, in the form it has.** The faults below come first | Documentation pages, sessions and skills already are files on the computer. They are compared by content and can be sent again without harm |
| **Claude's tools** (cards, log, memory) | **Reading from a copy: yes, with its age. "Write here now, send later": no** | Several people and sessions change the same cards at once, and Claude may be closed when a refusal comes back. The server must stay the judge |

The pages got what a copy would have given them in another way: the server keeps the lists and asks the database only for
what changed (ADR-020 in [`ARCHITECTURE.md`](../../ARCHITECTURE.md)). A board that was open before costs 9 reads.

## The proposal, point by point

| Proposed | Verdict |
|---|---|
| Install or update SQLite with `phd` | **Not needed.** [Node brings SQLite](https://nodejs.org/api/sqlite.html) from version 22.5, and `phd` still runs on Node 18. Plain files are enough. SQLite has no long-term version |
| The first request comes from the server and is kept | **Right.** Always show how old the copy is |
| Components read from the copy | **For `phd` and Claude only** |
| Sync every 5 minutes | **Only once a check asks "what changed since".** Today each check reads the whole project: 288 checks a day are about 860,000 reads for one computer on the largest project |
| Write to both at the same time | **Wrong.** [Two places cannot be written as one action](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html). The line drops in between, and the two differ. The safe order: note the change, send it, let the server decide, take over its answer |
| Go on working without a line, send when it is back | **Right for what is only added:** pages, sessions, log entries, notes. **Wrong for moves and edits:** they have to name what they started from, and the server refuses them when that has changed |

## What happens today without a line

Tested with the real agent against the real server code on one computer, 24 Dec 2026.

| | No connection | The server hangs or sleeps |
|---|---|---|
| Session start, each prompt | 0.1 s. Claude gets nothing and nobody is told | 3.6 s, then the same |
| The prompt you typed | Never reaches the log | Reaches it when the server was only slow |
| Claude's tools | Fail at once. Nothing is kept for later | 120 s, then they fail |
| Documentation pages, a session that goes on | Sent later, complete | Sent later, complete |
| A session that ends meanwhile | Never sent by itself, only by `phd sync`. Claude Code [deletes it after 30 days](https://code.claude.com/docs/en/claude-directory) | The same |

**A bad line does more harm than none:**

- The answer to "add a card" gets lost, Claude sends it again, and there are two cards. The same holds for log entries, notes and SOP steps.
- An old move that arrives late pulls a finished card back from Done.
- An edit that began with an old text replaces a newer one without a word.
- An answer that breaks off in the middle counts as an empty one in `phd`.

`phd` already saves a copy of cards, memory, SOP and the last log entries after each turn. Claude does not get it when the
dashboard is silent, and it stays on the computer after `phd logout`.

## What makes a copy production grade

1. Every change has a number of its own, so a repeat does nothing.
2. The computer asks "what changed since", and deletions are part of the answer.
3. When in doubt it fetches everything again.
4. The server decides rights and order.
5. Each kind of data has a rule for two changes at once.
6. The server can have every copy deleted.

Who works this way: [Trello](https://www.atlassian.com/blog/atlassian-engineering/sync-architecture),
[Linear](https://linear.app/now/rebuilding-delta-sync-read-path),
[Google Calendar](https://developers.google.com/workspace/calendar/api/guides/sync). What it costs: Trello worked about a
year and a half on it. The makers of [Zero](https://zero.rocicorp.dev/docs/connection), a tool for such copies, refuse
changes made without a line because supporting them costs too much. Android's guide counts an app as offline-first when it
[can be read without a line](https://developer.android.com/topic/architecture/data-layer/offline-first). Writing is optional.

## The order

Claude itself needs the internet. So the cases that count are a slow line, a line that drops and a server that sleeps, not days
without a connection. Server changes reach every computer at once. A new `phd` has to be installed by hand on each.

| | Step | Size | Risk |
|---|---|---|---|
| 1 | **A person's note is in two answers** (#card1354). Done on 24 Dec 2026 | Small | Claude reads a note twice |
| 2 | **A repeat counts once** (#card1408). The same call from the same sign-in within 10 minutes returns the first result and says so | Small, server only. A trial took 22 lines | A second entry that was wanted gets the old answer |
| 3 | **A cheap sync check** (#card1369). Each page keeps its fingerprint, and the lists come from what the server holds | Medium, server only | A missed change. Compare everything when the counts differ |
| 4 | **Moves and edits name what they started from** (#card1409). The server refuses them when that has changed | Medium, server only | Claude has to read the card again more often |
| 5 | **One `phd` release** (#card1410): a broken-off answer is a failure, the check every minute is off unless switched on (#card1407), the saved copy is shown at the start with its age, sessions that ended without a line are sent, copies go at sign-out | Medium to large | Claude takes an old copy for the present state, so its age comes first |
| 6 | **Honest pages** (#card1370): a failed load says so, unsaved words are kept | Medium | Drafts stay behind on a shared computer |
| 7 | **Then measure** how often a hook runs out of time and a repeat is caught. Only if lines really are bad: a waiting list for what is only added | Medium to large | Entries that are stuck or late |

**Smallest first step:** number 2. It ends the double entries for every computer, with no new `phd`.

**Not to build:** SQLite on each computer, writing to both places at once, pages that open without a line, a waiting list for
moves and edits, a sync engine.

**A cost for the owner to decide:** one server that never sleeps ends the wait of 5 to 9 s after a quiet time. At
[Google's default rate](https://cloud.google.com/run/pricing) it is about $13 a month for 1 CPU and 1 GiB, plus the time it works.

## Not known

- How often people really work on a bad line. It decides step 7.
- How often Claude repeats a call by itself after a lost answer.
- The repeats, late moves and old edits were tried on the memory and SQLite stores, not on Firestore. The code is the same.
