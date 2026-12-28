[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Store, find and recover files

Use **Drive** to organize documents in folders. Use **Files** to find something you already uploaded. Open a project’s own **Files** tab when you only want that project’s material.

## Put a document in a folder

1. Open [Drive](https://phd-engineer-322707862847.asia-south1.run.app/drive) in the sidebar. If there is no folder for the document yet, choose **New folder**, type `Website handover` in **Folder name** and choose **Create**.
2. Open the folder: select its name. The name now stands at the top, beside **All files**.
3. Choose **Upload** and pick the file. Or drag files onto the empty space in the open folder, or onto a folder tile or list row. Check the highlighted destination before you let go.
4. If the folder already has a file with this name, you are asked once, before anything is sent. **Replace** puts the older file into the Bin. **Keep both** adds a number to the name of the new file, such as `plan 2.md`. **Cancel** uploads nothing.
5. Wait until the line above the list says “Uploaded 1 file to Website handover.” Then open the file by its name to check it. Keep the original until you have checked the uploaded copy.

![An open folder in the Drive with three files and the button Upload](screen%20shots/drive-upload.webp)

![The question before a file takes the place of another one, with Replace, Keep both and Cancel](screen%20shots/upload-question.webp)

**While your files are sent**, the line above the list says **Uploading files**. You can add more meanwhile. They follow after the first ones.

**How large can a file be?** 32 MB in Drive, and 10 MB under **Files → Assets** of a project. A larger one is not sent, and a message says so.

**Names.** A file keeps its name in every language. Only signs that a computer cannot have in a file name, such as `:` or `?`, become `_`, and a name of more than 160 characters is made shorter. When your file has another name here because of that, the question shows both. A file that you uploaded earlier can still have `_` in place of its letters. Choose the pencil beside it and type its own name.

**To write a file here**, choose **New markdown file**. The name `Untitled.md` is selected, so what you type takes its place. Type `Contact instructions.md` and choose **Create**. The file opens. Choose **Edit**, write the instructions and choose **Save**. If you close it before, your words are there when you open it again in this browser. If the folder already has a file with that name, choose another one. A file with more than 500,000 characters shows only its beginning. Download it to change it. A Markdown file is a plain text document that can include headings, links and lists.

## Share a Drive folder

1. Open [Drive](https://phd-engineer-322707862847.asia-south1.run.app/drive). Put only the files you want to share in one folder.
2. Open that folder and check its name at the top. If you are searching, clear the search first.
3. Choose **Share folder** and enter the reader’s Google email.
4. Choose **Grant view access**. The reader now stands below, under **People with access**.
5. Choose **Copy link** beside their email. Send them the link yourself.

![The lower half of the window Share folder, with Grant view access and one reader with the button Copy link](screen%20shots/share-folder.webp)

The reader can browse, open and save files in this folder, including subfolders and later additions. They cannot change the files through the Guest Portal.

To stop sharing, open [Access → Guest Portal](https://phd-engineer-322707862847.asia-south1.run.app/access?tab=guest) and choose **Revoke** beside the folder. Choose **Revoke** once more to confirm. Check for other links to the same material.

## Find an uploaded file

1. If you remember the folder, return to **Drive**. Otherwise try **Search the whole drive** and part of the name.
2. For a file attached to work, open [Files](https://phd-engineer-322707862847.asia-south1.run.app/files). Clear old filters before trying a new search.
3. The names are there at once. Where each file is used can take some seconds more, because the dashboard looks through everything ever written. Meanwhile a line above the list says **Looking up where each file is used**. You can already search, filter and open files.
4. Open the matching result. **Used in** helps you find where it appears. Choose **Open original** to open the file itself, or download a copy if needed.
5. Inside a project, choose **Files** in the row below its name. On a phone, swipe that row sideways to find it. **Attachments** has the files added to work, and **Assets** beside it has the logos and icons of the project. A folder that you make there gets a name without spaces: “My pictures” is called “Mypictures”, and a message says so.
   Has Claude added a label or a colour since you opened the page? Then your next change is not saved at once. A message says “Somebody else changed the tags of this file meanwhile”, and the page shows the present ones. Make your change once more.
6. A pasted file is listed under the project that uses it. To list it under another one, open the menu with the three dots beside it and choose **Move to a project**. Choose **No project** when it belongs to none, such as a logo for everything. Your choice stays.

For a folder of instructions and examples that Claude should use, follow [Upload a skill](04-skills.md).

## Delete pasted files that nothing uses

1. Open [Files](https://phd-engineer-322707862847.asia-south1.run.app/files). Wait until the line above the list says how many files are unused. Before that the dashboard does not know it, and says nothing about it.
2. Tick **Unused only**. The list now shows only pasted files that nothing uses.
3. Tick each file that you do not need.
4. Choose **Delete 1 file**. The button counts the files you ticked. Then confirm. Pasted files are deleted for good.

![The list of files that nothing uses, with one ticked and the button Delete 1 file](screen%20shots/files-unused.webp)

To delete all of them at once, choose **Clean up unused** instead.

**What counts as unused.** Nothing in the dashboard shows the file: no card, note, document or conversation, and nothing in the Bin. A picture in a request you are still writing under **Prompt** is in use. The list says **Unsent request** and the project. Other people see that too, but not your words, and not that they are yours. A picture in a text that you have not saved yet counts as unused.

The dashboard looks each file up once more before it deletes it. A file that is used by now stays. If you had ticked it, you see where it is used and are asked again.

If the page says **Where the files are used could not be looked up**, choose **Try again**. The list stays, and nothing was deleted.

## Recover something you deleted

1. Open [Bin](https://phd-engineer-322707862847.asia-south1.run.app/bin). Find the correct name. The line below it says which project it belongs to, where it was and who deleted it. For a file in Drive it says the folder.
2. Choose **Restore** beside it.
3. Return to the original project or folder and check that the item is back.

![The Bin with a deleted card and a deleted file, each with its button Restore](screen%20shots/bin-restore.webp)

- **Its project or folder is in the Bin too?** A message says so and names the project. Restore that first, then the item.
- **A message says that it is still being deleted?** Wait a few minutes and choose the button again. This happens with a large project or folder that was deleted just now.
- **A message says that not all of it is back yet?** The restore of a large project or folder was stopped half way. Choose **Restore** again. What is missing comes back, and the item leaves the Bin.
- **A message says that a part of it is still there?** The deletion of a large project or folder was stopped half way. Choose **Restore** to get all of it back. To delete it for good, open it and delete it once more. Then choose **Delete forever** in the Bin again.
- **A file that another one replaced** is there too. Below its name stands **replaced by a newer file**. This also holds for a document that Claude saved again under the same name.
- **The name is taken when you restore?** The file comes back with a number, and a message tells you the new name. A file whose folder was deleted forever comes back at the top of the Drive.
- **You do not find it?** The page shows the newest 500 items. When there can be older ones, it says so at the top. To see them, delete some of the newer ones for good and load the page again. Check the original page, search filters and your local copies too. Pasted files never go to the Bin. They are deleted for good, by a person or by the daily clean-up of unused ones.

The Bin is part of the dashboard. For a copy outside of it, [download a backup](12-backup.md).

**Delete forever** removes the selected item permanently. **Empty bin** removes everything in the Bin, except for an item that is not completely deleted or restored yet. A message says so then. With many items it takes a few minutes, and the button says **Emptying** until it is done. Avoid both while trying to recover work.

A project that is deleted forever takes everything that was kept for it along: its files, its prompt, requests nobody sent yet, the access you gave to guests, and what was deleted in it before and is still in the Bin. Two things stay. Conversations with Claude stay under [Sessions](07-sessions.md) until you remove them there. Pictures that were pasted into cards and notes are cleaned up separately, as **Unused attachments** below.

## Decide how long to keep deleted items

Only an owner of the dashboard can change these numbers. Anyone else sees them.

1. Open [Settings → Files](https://phd-engineer-322707862847.asia-south1.run.app/settings?tab=files). Write down the current values before you change them.
2. In **Unused attachments, days**, enter how long to keep pasted files [that nothing uses](#delete-pasted-files-that-nothing-uses). Enter `0` to keep them.
3. In **Bin, days**, enter how long deleted items stay available to restore. Enter `0` to keep them until you empty the Bin.
4. Check both values, then choose **Save**. The message **Settings saved.** appears.

![The page Settings, Files with the days for unused attachments, the days for the Bin and the button Save](screen%20shots/files-retention.webp)

Both fields take a whole number. The largest is `3650`, which is ten years. A shorter time can affect older items at the next cleanup. Keeping more files uses storage. These settings cannot recover files that were already removed.

---

[← Previous](08-knowledge.md)  ·  [Contents](README.md)  ·  [Next · Manage sign-ins, connected devices and settings →](10-access.md)
