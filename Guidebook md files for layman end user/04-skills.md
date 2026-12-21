[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Upload a whole folder and use it as a skill

[Open Skills](https://phd-engineer-322707862847.asia-south1.run.app/skills) to keep a reusable set of instructions, examples or reference files for Claude. The library is shared across projects. Use **Drive** for documents you only want to store.

## Try one ordinary folder

1. In Finder, create a folder called `Website notes`. Put a short text file in it. Create a subfolder called `examples` and put a second file there. Your files can have different names from these.

```text
Website notes/
  writing-style.txt
  examples/
    contact.md
```

2. Check the folder for private material. Remove passwords, customer data, keys and anything you do not want in your workspace. The app skips items such as `.git`, `node_modules` and environment files like `.env`. Other files may still contain secrets.
3. In **Skills → Add skill**, select **Choose a folder**. Select **Website notes** itself and approve the browser’s file prompt. You can also drag the folder into the box.
4. Check **Skill name**, the file count and the size. For this example, keep `website-notes` if the name is free. Reusing a name adds a version to that skill.
5. Optionally write `First set of website examples` in **What changed**. Choose **Add skill** in the window. Leave the tab open while it reads and sends files.
6. When the skill page opens, scroll to **Files**. Expand **examples** and open **contact.md**, or the file you put there. Check its contents.

![Folder preview showing the generated name website-notes and three files](images/skill-folder.png)

**Why three files?** Claude starts with a small instruction file called `SKILL.md`. The dashboard created this file in the uploaded copy because the example folder had none. The two originals on your Mac stay where they were.

![The published website-notes skill with its generated guide and the examples folder](images/skill-saved.png)

## If your folder already contains a skill

- Select the folder that contains the main `SKILL.md`. A valid guide supplies its own name and instructions. Read them before publishing.
- If the guide is invalid or too large, select **Keep original files and create a new SKILL.md** when offered. Your originals go under `source/` in the copy. The new guide treats them as reference material. To preserve executable instructions, fix the original guide and select the folder again.
- One selected folder becomes **one skill**. For three separately named skills, upload each of the three skill folders separately. Only files and the paths leading to them are included. Empty folders may disappear.

## Publish and use it

1. Look for **published** and the version number. Your own upload can publish immediately. A version that needs review appears in **Update requests**. Open it, review the changes and checks, then choose **Publish** only if you trust the contents.
2. In a connected Claude session, try “Use website-notes. Read examples/contact.md and give me a checklist for the Contact form. Leave the files unchanged.”
3. To install a published skill for Claude Code on just the current linked Mac, run the command below in Terminal. Replace the name if you chose a different one.

```sh
phd skills install website-notes
```

To bring every file to this computer at once, use `phd skills install website-notes --full`. Replace `website-notes` with your skill’s name and check you have enough disk space.

For automatic installation everywhere, enable **Install on every linked device**. Linked devices pick it up at the next session. Switching this off leaves existing installations in place.

## Make a change or undo it

1. Edit your local folder, open the existing skill and choose **New version**.
2. Select the complete updated folder, write what changed and choose **Add version**. Include the files you want to keep.
3. Review the new version and publish it if required. An identical folder needs no new version.
4. To undo a change, find a known good version and select **Go back to this**. Use **Download .zip** to keep a separate copy.

## Large folders

The dashboard has no default cap on individual file size, total folder size, number of files or library size for this workflow. It sends long file lists in groups and reuses file contents already stored. Browser memory, connection speed, cloud storage availability and costs still matter.

- Prefer **Choose a folder** for large uploads. **Choose a .zip** works for ordinary archives. If an archive is too large to unpack in the browser or fails a safety check, extract a trusted copy in Finder first.
- Keep the Mac awake and connected. If the upload stops, check the skill’s version list before retrying. Choose the folder again if it has not arrived.
- If a path is rejected, shorten long names and reduce deeply nested folders in a copy. The app checks paths and the main guide for safety. The main `SKILL.md` has a 128,000-byte limit. Large reference files can sit beside it.
- The folder-upload changes apply to **Skills**. Other areas, such as attachments and Drive, have their own upload rules.

---

[← Previous](03-github.md)  ·  [Contents](README.md)  ·  [Next · Connect a Mac or Linux computer to Claude Code →](05-connect-mac.md)
