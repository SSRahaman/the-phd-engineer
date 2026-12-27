# Files

The names of all uploaded files are there at once. Where each file is used follows in a second answer, because it needs a search through everything ever written. This page says how the two work together, what they cost, and which rules protect a file that is still used.

## Two answers

| The page asks | It gets | Billed rows | Time |
| --- | --- | --- | --- |
| `GET /api/files?list=1` | every file with size, date, kind and project | 2,110 | 0.15 s |
| `GET /api/files/places` | where each pasted file is used | 10,979 | 0.8 s |
| Before: `GET /api/files` and `GET /api/projects` | both together, and nothing on the page until then | 13,290 | 7.9 s |

With `&project=ID` the list reads 1,624 rows instead. The search is the same.

This was measured on one Mac with a made-up workspace: 2,000 files, 1,350 pages, 1,300 cards with 5,200 moves, 2,500 log entries, 300 conversations and 60 texts in Drive. A stand-in for the database (`test/firestoreStandIn.ts`) took 45 ms for each question, and a file from the bucket 40 ms. The live service needed 20.6 s for everything and 13.6 s for the largest project on 22 and 23 Dec 2026. On 27 Dec 2026, with 298 files, the whole list still took 7.7 to 18.3 s there. After the change on the same day the names came in 0.2 s and the places in 2.7 to 2.9 s.

The page has the whole list and narrows it down itself. A filter or a search asks the server nothing.

`GET /api/files` without `list=1` still brings everything in one answer. `phd_list_files`, scripts and a tab from the release before need it. It is put together from the same two halves (`src/lib/fileList.ts`) and reads no more than they do.

## Rules that protect a used file

A pasted file that is called unused can be deleted for good, by a person or by the daily clean-up.

- **Nothing says "unused" before the search has ended.** No row, no count and no filter. Until then `usedIn` is `undefined`, and that is not the same as an empty list.
- **A search speaks only for the files that were in the list when it was asked for** (`src/components/files/filesFeed.ts`). A file that came later may stand in a text the search had already passed. It is looked up again. So is one that left the list and came back: a picture from Claude Code has its id from its content.
- **Every caller gets a search that began after it asked** (`usageIndex` in `src/lib/files.ts`). One search runs at a time. Everyone who arrives meanwhile shares the next one.
- **The result is not kept for the next reader.** Product docs, feature notes and prompt templates are saved without an event, and the event of another server can come late. A kept result could call a picture unused that someone put into a text a second ago. For 30 seconds it serves one purpose: to refuse the deletion of a file it saw in use.
- **A project that a person chose stays.** The search files a paste under the project that uses it, but looks at the file again first. The person may have moved it while the search ran. It is done before the answer goes out: work left behind stands still on Cloud Run until the next request, and that may be the one that moves the file. **No project** is a choice too. The record says so (`noProject`), and neither the search nor the page files the picture anywhere else. Until 27 Dec 2026 the next look at Files undid it (#card1571).
- **A request that is not sent yet counts as a use.** The Prompt tab keeps it in the collection `promptDrafts`, outside the tables, so a picture in it was called unused, and the daily clean-up deleted it for good (#card1571). The request belongs to one person. Everybody who opens Files reads **Unsent request** and the project, and never its words or whose it is. The id is left out as well: it is made from the person’s.
- **The Bin is read last,** when every other table has been. A row that is deleted during the search moves there. Read side by side, it could be missing from both.
- **One failed read ends the search** with `UsageUnknown`, and the answer is 503. Nothing is deleted. The page keeps the list, says that the places could not be looked up and offers **Try again**.
- **A new table is searched without anyone thinking of it.** Left out are four tables that cannot show a picture (`NOT_CONTENT`) and three columns with the paths of a project’s code (`NO_TEXT`). Never add one that a person or Claude writes a text into.
- **`force` goes only with files that the question named as used.** The server looks up all others once more before it deletes them.

## An asset that is moved

The key of an asset’s file is made of its folder and name, so a move to another folder also moves the file. The order protects it (`PATCH` in `src/app/api/assets/[id]/route.ts`, #card1566):

1. Is there another file of this name in the new folder? Then the answer is 409. The move would replace that file.
2. Store a copy under the new key.
3. Write down the new place, if the asset has not changed since its file was read. A new version has the same key, so the time of the asset is compared as well.
4. Delete the old copy, unless somebody has uploaded a file of that name to the old folder meanwhile.

When step 3 fails, or somebody deletes or moves the asset in that moment, only a copy goes that no asset, no Drive file and nothing in the Bin names (`unreferenced` in `rowStore.ts`). Until 27 Dec 2026 step 4 came before step 3, and the asset or the entry in the Bin was left without its file.

An upload stores the file first and then writes the asset. A move that ends between the two takes the file away, so the upload looks once more and stores it again (`POST` in `src/app/api/projects/[id]/assets/route.ts`). The new version is then an asset of its own in the old folder.

A folder name goes through `assetFolder` in `src/lib/assetKey.ts`, wherever it comes in. The object store leaves `.` and empty parts out of a key. `./icons` would be a second folder with the files of `icons`.

Drive has no such step. The key there is made of the id, and a file that is renamed or moved keeps it.

## Cost and memory

- The search runs when Files is opened, when the reader comes back to the open page (at most every 30 seconds), when a file has not been looked up yet, when the page learns that what it shows is out of date, and before a delete. The daily clean-up runs it when a pasted file is old enough to be removed. **No open page runs it on a timer.** Every time it reads all rows again.
- It reads five tables and eight stored texts at a time (`READS_AT_ONCE`, `TEXTS_AT_ONCE`). What is read is in memory while it is searched, and the server has 512 MB. With pages of 20 KB it holds 17 MB at most, with pages of 100 KB 45 MB. One table after another it was 13 and 41 MB.
- Without a pasted file in the list nothing is searched.

## Check it

```sh
node --import ./test/resolve-ts.mjs --test test/filesOpen.test.ts test/filesFeed.test.ts test/secData2Files.test.ts test/assetMove.test.ts test/readCost.test.ts
```

`filesOpen` holds the care of the search and the two answers, `filesFeed` what the page says and asks, `secData2Files` deleting, `assetMove` the move of an asset, and `readCost` the limit on reads.
