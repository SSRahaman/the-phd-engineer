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
- **The daily clean-up deletes nothing in a workspace without a project,** and a file that had no record counts from the day it was found (`foundAt`). To the wrong database every picture in the bucket looks old and unused: after a deploy that named another one, or with a backup that is older than the pictures. Skill files have had the same guard from the start (#card1998). The button **Clean up unused** is not held back: the page has counted the files for the person who presses it.
- **One failed read ends the search** with `UsageUnknown`, and the answer is 503. Nothing is deleted. The page keeps the list, says that the places could not be looked up and offers **Try again**.
- **A new table is searched without anyone thinking of it.** Left out are four tables that cannot show a picture (`NOT_CONTENT`) and three columns with the paths of a project’s code (`NO_TEXT`). Never add one that a person or Claude writes a text into.
- **`force` goes only with files that the question named as used.** The server looks up all others once more before it deletes them.

## A storage name holds one version of one file

The bytes are stored first, under a name that nothing has: `drive/<random id>` for the Drive, `assets/<project>/<random id>/<file name>` for a project (`src/lib/storeFile.ts`). The row that names them is what makes them the file. **Nothing is ever stored over the bytes of a file.** Until 27 Dec 2026 an upload under a taken name did exactly that, and the older file was in no Bin (#card1581). The reasons are in ADR-023.

| What happens | The row | The older bytes |
| --- | --- | --- |
| An upload under a taken name, **Replace** | keeps its id and names the new bytes, so a link, the logo and an icon show the new file | go to the Bin as a file of their own, "replaced by a newer file" |
| The same, **Keep both** | a new one: `plan 2.md` in the Drive, `plan-2.md` for an asset | stay |
| The same file sent again | as it was | stay |
| The same file sent again, while the stored one cannot be read | as with **Replace**, which mends it (#card1655) | go to the Bin as they are |
| A document saved by its name alone, as `phd_add_drive_doc` does | as with **Replace** | go to the Bin |
| An edit of a text in the Drive | keeps its id and names the new bytes | are deleted after the row is stored. The edit says which text it began from, and is refused when the file holds another one |
| A move to another folder, or a new name | only the row changes | stay |

- **The new version and the entry in the Bin are one write** (`putFile` in `src/lib/store/rowStore.ts`). It counts only while the row is the one that was read. Otherwise the server looks again, up to five times: somebody has replaced, renamed, moved or deleted the file in that moment.
- **Deleting works the same way.** A version that comes in while a file is deleted gets into the Bin too, and so does a file that comes into a folder while the folder is deleted. On Firestore a folder with more than 400 files goes in several commits. When a later one is refused, the next try takes up what the first ones deleted, so the Bin has the folder once.
- **What is put into a folder of the Drive writes the folder along.** A folder that is gone answers 404 with a sentence, and nothing is stored.
- **Deleted twice is deleted** (#card1797): a file or folder in the Bin answers “ok” again, because somebody else deleted it, or the answer to the first press was lost. What never was there answers 404 with a sentence. A product, a link for guests and a computer do not go to the Bin and answer 404 the second time, and their pages take that as done. `DELETE /api/files` takes a list, so it names such a file under `skipped`, as “already gone”.
- **Only `projectId: null` takes a pasted file out of its project** (`PATCH /api/attachments/ID`, #card1797). Without the field it is refused. A file that somebody took out keeps `noProject`, and the search for its place then leaves it alone for good.
- **When the row was not stored, the bytes go again,** but only when no row and no entry of the Bin names them. A row can be stored although its answer got lost. After a refusal, a folder that is gone for example, only the rows are asked: nothing was stored, and the Bin would cost two reads for each file in it.
- **A reader can hold an older row.** `readDriveFile` looks at the row again when the bytes it names are gone. The search for used pictures does so too: without the words of a text, a picture in it would count as unused.
- **A text in the Bin still uses its pictures.** Restore brings it back, so the search reads the texts of the Drive that are in the Bin too, one read of the file store for each. Without that, a pasted picture that only the replaced version shows was deleted after 30 days.
- **Restore** gives a file the next free name when its own is taken, and answers it (`as`). A file whose folder is in the Bin is refused with a sentence. A file whose folder was deleted for good comes back at the top of the Drive (`atTop`).
- **Deleting for good** asks who else names the bytes (`unreferenced`): every row, and the entries of the Bin that can. For an asset these are all of its project, so the nightly run asks once for up to 100 files. For a file of the Drive they are the ones about the same file or about a folder above it.
- **The page of the Bin shows the newest 500 entries** (`BIN_SHOWN`), which is the most that `listTrash` gives, and says so when there can be older ones. Each version that Claude replaces is an entry, so it fills much faster than before. The older ones are found and restored only when newer ones are gone.
- **Each line of the Bin names the project and the place** (#card1655). `binEntries` in `src/lib/bin.ts` reads one row for each project that something was deleted in. The folders of a Drive item are written into the entry when it is deleted or replaced (`placeOf` in `rowStore.ts`), one read for each folder above it. Entries from before 27 December 2026 say only "file" or "folder".
- **Every address of a file ends with its time** (`?v=`). The id stays when a new version comes, and the browser keeps what it has read: one minute for the Drive, five for assets. Without the time, a click on a file that was replaced just now opened the older one.
- **Files from before keep their older storage names,** and everything reads them as before. The next version gets a new one.
- **An asset deleted before 27 Dec 2026 can have lost its bytes already,** to a file that was uploaded under its name afterwards. Restore refuses it with a sentence. It would come back with the newer file in it.

The question is asked by the page (`src/components/useUpload.tsx`), once for the whole selection and before the first file is sent. It reads the folder and compares the names that the server will give (`src/lib/fileName.ts`, the same code on both sides). When the folder cannot be read, or its list breaks off, nothing is uploaded and the page says so. Because the server changes some signs, the question shows the name of the file as the person knows it, and beside it the one it has here when a person can see a difference between the two. Two selections follow each other, also when they go to different folders: side by side their questions took the place of each other, and of two versions the older could arrive last. What did not arrive is told in one message for each reason, with the number of files. A file over 32 MB (`MAX_UPLOAD_BODY`) is not sent at all, and the message names the limit: the host in front of the dashboard refuses such a file with a page of its own, and the person was told to check the connection (#card1655). Whoever leaves the page before the question is answered is told that nothing was sent. Every file is sent with `taken=both` unless the person chose to replace it, so a name that somebody takes in the meantime costs nobody a file.

**A name keeps its letters in every script** (#card1606, `src/lib/fileName.ts`). Until 27 Dec 2026 everything but a to z, digits and a few signs became `_`, so a Bengali name was a row of underscores.

- In the Drive only what no computer takes in a file name becomes `_`: `< > : " / \ | ? *` and control characters. A tab or a line break becomes a space. Among a project's assets every sign becomes `_` that is no letter or digit, also a space, because such a name stands in addresses that people write into code. In the name of an asset folder such a sign is left out.
- Signs that nobody sees are left out (`isInvisible` in `src/lib/docs/paths.ts`), because they can show a name as another one. The two joiners stay, because Bengali and Persian words need them, and so does the sign that chooses the look of an emoji. At the beginning of a name and behind a plain letter, digit or sign these do nothing, so there they go too.
- A name is stored in one form (NFC). A Mac can write "ö" as two signs, and the same file would be there twice. A new name that a person types in the Drive, for a file or a folder, gets the same form. It may have every sign, `:` too.
- **What comes out of these rules stays as it is when it comes in again.** The page shows an asset folder under the name it worked out, and Claude saves a document again under the name it was told. `takenNames` tries this with 60,000 made-up names.
- **A file is found however the word is typed** (`lookedFor`). A Bengali keyboard types `য়` as one sign, and the stored name has two. So the word and the name are compared in one form and without joiners: in the Drive, under Files, among the assets, and for Claude in `phd_search_drive` and `phd_list_files`.
- A name has at most 160 characters in the Drive and 120 among the assets. A longer one loses characters before its ending. The number that **Keep both** adds comes on top. A name that somebody types in the Drive, for a new folder, a new document or a file that is there, has the same 160, with its ending. The field takes no more, unless the file has a longer name already, and the server refuses a longer one with a sentence.
- **The storage name of an asset stays plain** (`assetKey`): some disks take 255 bytes for one name, and a Bengali letter has three.
- Files from before keep the name they have. `Gr__e.pdf` is another name than `Größe.pdf`, so nobody is asked when the file is uploaded again, and both are there.

A folder name goes through `assetFolder` in `src/lib/assetKey.ts`, wherever it comes in, also in the address that lists one folder (`?folder=`) and on the page: a new folder is opened under the name that the server gave it. `./icons` would be a second folder beside `icons` that looks like the same one.

## The folders of the bucket

`BUCKET_LAYOUT` in `src/lib/store/bucketLayout.ts` names every folder, and **Settings → Cloud** lists them. A bucket has no real folders. One shows when a file is in it, or a marker (`.keep`) that the deploy script and **Create folders** write (`foldersThere`).

- **A folder that is not there yet is no warning** (#card1917). It comes with its first file, so nobody has anything to do. Only a bucket that cannot be asked is a warning. Until 29 December 2026 the page said **Needs attention** for every folder without a marker, also for one with pictures in it.
- **`skills/staging/` gets no marker** (`emptied`). The bucket's own rule deletes everything in it after a day. A marker was gone a day after **Create folders**, and the warning was back.
- **The table says Present, Empty or Unknown.** Unknown (`present: null`) means that the bucket could not be asked. Without it, folders full of files would be called empty during an outage.
- **A new folder in the list needs no step after a release.** `gcloud run deploy` makes no markers.

`test/cloudFolders.test.ts` runs this on stand-ins for Cloud Storage and S3.

## Cost and memory

- The search runs when Files is opened, when the reader comes back to the open page (at most every 30 seconds), when a file has not been looked up yet, when the page learns that what it shows is out of date, and before a delete. The daily clean-up runs it when a pasted file is old enough to be removed. **No open page runs it on a timer.** Every time it reads all rows again.
- It reads five tables and eight stored texts at a time (`READS_AT_ONCE`, `TEXTS_AT_ONCE`). What is read is in memory while it is searched, and the server has 512 MB. With pages of 20 KB it holds 17 MB at most, with pages of 100 KB 45 MB. One table after another it was 13 and 41 MB.
- Without a pasted file in the list nothing is searched.
- **A database and its files belong together.** Two dashboards share both or neither, because each deletes the files that its own database does not know. `guard_others` in `deploy/deploy.sh` refuses a pair that shares only one of the two, and a second dashboard gets a database and a bucket named after its service (#card1999). Two dashboards can use one bucket when each has a folder in it (`PHD_GCS_PREFIX`, `PHD_S3_PREFIX`). Whoever sets a dashboard up by hand has to keep this rule: the app cannot see who else uses its bucket.
- What the daily clean-up did stands in `settings/housekeeping`, with a reason for each part that failed. **Settings → Cloud** reads it ([Cloud check](Cloud%20check.md)).
- An upload costs 2 or 3 database reads and 1 or 2 writes, one that replaces a file 4 or 5 reads and 3 or 4 writes. Before #card1581 it was 1 or 2 reads and 1 write. More come from the look for a file of that name, the entry in the Bin and the folder, which is written along. An edit costs 2 reads and 1 write, as before.
- Deleting a folder of the Drive reads each file twice: once to find it, and once because its row must still be the one that was found.

## Check it

```sh
node --import ./test/resolve-ts.mjs --test test/filesOpen.test.ts test/filesFeed.test.ts test/secData2Files.test.ts test/takenNames.test.ts test/assetMove.test.ts test/readCost.test.ts
```

`filesOpen` holds the care of the search and the two answers, `filesFeed` what the page says and asks, `secData2Files` deleting, `takenNames` uploads under a taken name and the names themselves, `assetMove` the move of an asset, and `readCost` the limit on reads.
