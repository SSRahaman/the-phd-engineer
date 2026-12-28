# Deleting for good

A deleted thing goes to the Bin first and can be restored. This page says what happens when it leaves the Bin: a person chooses **Delete forever** or **Empty bin**, or the nightly run finds it older than the days in **Settings → Files**.

`src/lib/bin.ts` does all three. The routes `/api/trash` and `/api/trash/[id]` and `runHousekeeping` in `files.ts` only call it. Before 27 Dec 2026 each did its own steps, and each left something of a project behind (#card1563).

## What goes with a project

| Where | What |
| --- | --- |
| Tables | Every row of the project, with the Bin entry that holds them. Tasks from before the board, and what an open page saved while the project was in the Bin, such as a new board, also when it was deleted again (`store.forgetProject`) |
| Collections | Requests nobody sent yet, access given to guests, the project's folder on each computer, Git states, what computers found in the code, the list of used skills, the state of the documentation sync |
| File store | `assets/<project>/`, `documentation/<project>/`, the prompt templates and the feature notes of the project and of each app |

## What goes with one page or file

A deleted file, a picture of the documentation and an uploaded asset take their stored file along. It stays while anything of the project still shows it: another page or asset, or another entry of the Bin. Two pages with the same picture share one file. Two versions of an asset or a Drive file from before 27 Dec 2026 can share one too. Newer ones never do ([Files](Files.md#a-storage-name-holds-one-version-of-one-file)).

Until 27 Dec 2026 a picture of the documentation left its file behind until the project itself was deleted for good (#card1574).

## What stays

- **Claude sessions**, with their messages and pictures. They are a person's own history, as when a computer is removed. The person deletes them under **Sessions**.
- **Pasted pictures.** One can be shown in another project or in the Drive too. The nightly run deletes those that nothing shows, after the days in **Settings → Files**.
- **The group of connected projects**, also when this was its last one. Another project of the group can be in the Bin and joins it again when it is restored. No page shows an empty group.
- **The Drive**, the skills library and everything else that belongs to the workspace.
- **The access of a guest to a folder of the Drive or to one page.** It opens nothing any more, and the guest's list leaves it out (`stillThere` in `sharing.ts`). The access to a page goes with its project. The one to a folder stays until the owner chooses **Revoke**. Before 28 Dec 2026 the list still showed the name, and opening it told the guest to check the account (#card1664).
- **The audit log**, for 180 days.

## A new place

`TABLE_FATE`, `COLLECTION_FATE` and `FOLDER_FATE` in `bin.ts` hold one line for each table, collection and folder. A function removes what the place holds of one project. A text says why nothing is removed.

- `test/binSuite.ts` fails when a place has no line.
- It also puts something of a project into every place that has a function, deletes the project for good, and looks for its id everywhere. A place it does not fill fails too, so add the new place there.

## Rules

- **Never for a project that is there or can be restored.** `store.forgetProject` asks before anything is removed. An imported workspace can hold an entry of a project that exists.
- **A restore in the same moment** brings back all of the project, or nothing. `restoreTrash` writes the entry before the rows. When the entry is gone by then, the person reads that it is no longer in the Bin.
- **A restore that was cut off** is finished by the next click on **Restore**. The entry leaves the Bin in a write of its own, and on Firestore a large project comes back in pieces of 400 rows. When the server stops in between, a part is there and the entry too. The next restore brings what is missing and leaves what is there, because somebody may have changed it since. Before #card1655 the person read that "something newer" had taken its place, and that was the restored project itself. A page and a note are the exception: they can get their old id when they are sent again, so only an unchanged one counts as restored. A changed one is refused, and its older words stay in the Bin.
- **Restore while the deletion still goes on is refused** ("“Harbour” is still being deleted. Try again in a few minutes."). On Firestore a deletion of more than 400 rows goes in pieces as well. The entry is written first and the project's own row goes last, so half a deletion looks like half a restore. A restore in that moment took the entry away, and the deletion went on and took the rest. Now a restore writes `restoring` into its entry with its first rows. An entry without it, of a thing that is still there, is left alone until ten minutes after the deletion began. The mark is asked for once more before the refusal, because somebody else can have begun a restore since the entry was read. After that the deletion was cut off, and Restore brings everything back (#card1655).
- **Delete forever while the deletion still goes on is refused** with the same sentence, and **Empty bin** leaves such an entry out and says how many stay (`purge` in `rowStore.ts`). A project or a folder is there until the last piece of its deletion. So a purge in that moment took it for one that is still in use, removed nothing of its files, and took the entry away. After the last piece nothing knew of those files any more (#card1664).
- **What is no longer in the Bin is not there** (404), also the second time: there is nothing left of it. The page takes the row away and says that it was restored or deleted meanwhile.
- **Delete forever of something that came back in part is refused** ("Not all of “Harbour” is back yet. Choose Restore again, and it leaves the Bin when everything is there."), and **Empty bin** leaves it out. A server can stop between two pieces of a restore. The project is on its page again then, with a part of its cards, and its entry looks like a leftover. It is the only place that holds the rest: of 900 cards, 508 were gone for good after that click. The same click while a restore still went on took the bytes of the files that were not back yet. This holds for a day after the restore began (`HALF_WAY_MS`). After that the entry can go again, or one that only lost the last step of its restore would stay for ever. Who does not want the thing at all deletes it again, and then both entries can go.
- **Delete forever after a deletion that was cut off is refused** ("A part of “Harbour” is still there, because its deletion was stopped half way. Choose Restore to get all of it back. To delete it for good, delete that part first."), and **Empty bin** leaves it out. A server can stop between two pieces of a deletion too. The project is on its page then with what is left of it, and its entry alone holds the rest. Ten minutes after the deletion nothing kept the entry any more: after **Delete forever** a project of 900 cards was still on its page, with 102 of them. This holds for a day too (#card1664).
- **A restore that begins in the middle of Delete forever** keeps its files. The purge has read the entry then, and on Firestore a large folder comes back in pieces. When the files were looked up, 502 of 900 had no row yet, and their bytes were deleted. Now the purge asks whether the thing is there before it deletes the entry, and once more after that. What is there only then came back meanwhile. No other restore can begin, because each one writes into the entry with its first piece. The files of such a thing are left to the nightly run (`later` in `Purged`), and it deletes those that no row names (#card1664).
- **The page shows what it waits for,** because an answer may take five minutes (`LONG_MS`). The buttons of a row are off until its own answer, also when another row is pressed meanwhile, and **Empty bin** is off and says **Emptying** (`BinView.tsx`).
- **A project that somebody renames in the moment of its deletion** comes back with the new name, and the same is true for its Git account or a new index (#card1675). Its row is deleted only as it was read. If it is another one by now, everything is read again. In a deletion of more than 400 rows the first pieces are gone by then. So the rows that only the first entry still has go into the new one, and the first entry leaves the Bin: one entry holds all of it. A new logo or new colours do not count, because they write no new version of the project. On Firestore they change its row all the same, and that refused the last piece of a large deletion. The project then stood half deleted on its page, with an error. Now such a refusal also means that everything is read again (`write` in `firestore/rows.ts`).
- **A deletion while the restore still goes on** leaves both entries in the Bin. A large project comes back in pieces, and the pieces that are stored after such a deletion have no board to be on. The older entry stays then, and the person reads "“Harbour” was deleted again while it came back. The Bin has it twice now. Restore the newest one first, then this one." Before #card1655 the older entry left the Bin as if all was well. Of 1,000 cards, 608 were on no board and in no entry.
- **Two people who press Restore in the same moment** both bring back what is missing. Whoever finds that the other was faster looks again and goes on from there. One reads that it is restored, the other that it is no longer in the Bin.
- **What was deleted before its project keeps its own entry.** While the project is in the Bin too, a restore of it is refused with "Its project “Harbour” is in the Bin too. Restore the project first, then try again." The sentence names the project, because the Bin can hold several. The page of the Bin names it too, on the line of each entry. The purge of the project takes these entries along (`store.forgetProject`), and the page of the Bin takes them off its list and says how many (`BinView.tsx`). Until 27 Dec 2026 they were removed as soon as the project went to the Bin, and were missing when it came back.
- **A connection never keeps a project in the Bin for ever.** The entry of a deleted project holds its connections to other projects. While such a project is in the Bin too, the restore is refused and names it. When it was deleted for good, `restoreTrash` leaves the connection out, because it leads nowhere. Until 27 Dec 2026 a project like this could never be restored, and the nightly run deleted it later.
- **A project comes back when its name is free.** Its slug can be in use by a newer project of that name which was renamed since. No page shows or changes a slug, so the one that comes back gets the next free one (`harbour-2`). Until 27 Dec 2026 the restore asked to rename the newer project, and was refused after that too.
- **An unfinished purge is finished at night.** A note `purge-<project>` goes into `settings` before the entry leaves the Bin, because after that nothing says which project it was. So a server that stops in the middle loses nothing. The files that the entries name get a note too (`purge-files-<random id>`), and the next night deletes those that nothing names by then. Until 27 Dec 2026 their bytes stayed for ever when the purge broke off between the two steps (#card1581). The note leaves when every place is empty. One place that fails does not stop the others, and one project does not stop the next. A file that is still there after it was deleted counts as a failure: a folder store does not say when the disk kept it.
- **The nightly run starts at the oldest entry** and stops at the first one that is too young. It removes up to 500 a night and goes on from there the next night. Before, it read the newest 500 entries, and an older one behind them stayed for ever.
- **An entry that cannot be removed is passed over** until the next night.
- **A session that goes on after the purge is still stored.** Its skills make no new list (`src/lib/skills/used.ts` asks for the project only when a list would be made). What a computer sends by itself is refused, and so are the prompt template and the feature notes.
- **Nothing new is stored for a project that is gone.** A page can still be open on it. Every address that adds something to a project asks first. For a note, a memory entry, an SOP step, a roadmap item, a page, a log line, a cheatsheet, an icon, a file, a folder or a board that is `projectGone` in `src/lib/api.ts`: one database read for each save, and the answer is 404 with "This project was deleted for good, so this was not saved. Copy what you still need from this page." The page shows that sentence as it is (`src/lib/projectGone.ts`), because its own words for 404 speak of the note or the page. The words stay in the page and in the browser. The other addresses ask for the project itself. A new lane (`POST /api/columns`) names only its board, so it asks for the board, also while the project is in the Bin. `test/binSuite.ts` holds the list of addresses, and a new one fails until it has a line there. Before 27 Dec 2026 such a row stayed for ever and no page showed it (#card1576).
- **While the project is in the Bin, such a save is still stored.** It is there again when the project is restored, and goes along when it is not. A note or a page that is sent again, because the answer to its first save was lost, has the id of the older one. The older one then comes back beside it with an id of its own, unless both say the same (#card1655). Until then the project could not be restored at all. A file that such a page uploaded keeps its name, and the older file of that name comes back under the next free one, `plan-2.txt`. An icon, a folder and a command sheet have one place each, so the newer one stays there, as after any other save (#card1664).
- **Not covered:** a save that asks in the very moment before the purge and is written after its rows were looked for.

## Drafts from before 27 Dec 2026

A request that was not sent is kept under a hash of the person, the project and the app, and it did not say which project it is for. Drafts have no expiry. So the purge makes the hash again for each person and each app of the project. A draft saved since then carries the project's id. An older one stays when its writer was removed, or its app left the bench, before the project was deleted.

Projects that were deleted for good before this release left their files and drafts behind. Nothing looks for those.

## What it reads

| | Before | Now |
| --- | --- | --- |
| Delete one card or note, 501 entries in the Bin | 506 | 1 to 4 |
| Delete one project | the whole Bin | 28 to 31 |
| A night with nothing to remove | up to 500 | 21 |

A page's picture or an asset reads two rows more for each deleted page or asset of the same project, because one of them can have the same stored file. A file of the Drive reads 7, however many are in the Bin: another entry can name its bytes only when it is about the same file or about a folder above it, and those are asked for by their ids (`unreferenced`). Each folder above it costs one read more. **Not covered:** a restore of more than 400 files that broke off, after which one of the files was moved to another folder and then deleted for good. The entry that stayed names it, but is about the folder it was in before.

## Verify

Run `test/bin.test.ts`, `test/bin.firestoreStandIn.test.ts` and the store suites. `npm run test:sqlite` and `npm run test:postgres` run the first one on those databases.
