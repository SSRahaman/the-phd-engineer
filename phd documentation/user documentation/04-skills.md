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

![Folder preview showing the generated name website-notes and three files](screen%20shots/skill-folder.png)

**Why three files?** Claude starts with a small instruction file called `SKILL.md`. The dashboard created this file in the uploaded copy because the example folder had none. The two originals on your Mac stay where they were.

![The published website-notes skill with its generated guide and the examples folder](screen%20shots/skill-saved.png)

## If your folder already contains a skill

- Select the folder that contains the main `SKILL.md`. A valid guide supplies its own name and instructions. Read them before publishing.
- “SKILL.md has no name and no description at its top” means that the file is an ordinary text and no guide for Claude yet. If the guide is invalid or too large, select **Keep original files and create a new SKILL.md** below the message. Your originals go under `source/` in the copy. The new guide treats them as reference material. To preserve executable instructions, fix the original guide and select the folder again.
- One selected folder becomes **one skill**. For three separately named skills, upload each of the three skill folders separately. Only files and the paths leading to them are included. Empty folders may disappear.

## Publish and use it

1. Look for **published** and the version number. Your own upload can publish immediately. A version that needs review appears in **Update requests**. Open it, review the changes and checks, then choose **Publish** only if you trust the contents.
2. In a connected Claude session, try “Use website-notes. Read examples/contact.md and give me a checklist for the Contact form. Leave the files unchanged.”
3. To install a published skill for Claude Code on just the current linked Mac, run the command below in Terminal. Replace the name if you chose a different one.

```sh
phd skills install website-notes
```

To bring every file to this computer at once, use `phd skills install website-notes --full`. Replace `website-notes` with your skill’s name and check you have enough disk space.

## Turn on auto-sync for several skills

1. On each computer, open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect) and install or update the agent. Check `phd --version` in Terminal. Use version 0.3.1 or later. Sign in if needed, then run `phd skills auto on`. If you switched [background sync](05-connect-mac.md#control-background-sync) on there, run `phd context stop` after an update, wait a few seconds, then run `phd context start`. It then uses the new version.
2. Sign in to [Skills](https://phd-engineer-322707862847.asia-south1.run.app/skills) as the workspace owner. Search for a word if you only want a group. In this example, `design` finds two of three skills.
3. Check individual boxes or choose **Select all shown**. Check the selected count. **Clear** cancels your selection.
4. Choose **Enable auto-sync**. The **Auto-sync** badge shows which published skills will be delivered. Skills outside the filter keep their settings.

![Two design skills selected on the Skills page](screen%20shots/bulk-skills.png)

5. Start Claude Code in a linked project. It checks for new versions and downloads them. With [background sync](05-connect-mac.md#control-background-sync) on, the computer also checks every five minutes by itself. For an immediate check, run the following commands in Terminal.

```sh
phd skills sync
phd skills status
```

For a quick preview on macOS or Linux, run `phd skills status | head -8`. To see the whole list, run `phd skills status` by itself.

6. On a Mac, press **Shift + Command + G** in Finder. Enter `~/.claude/skills` and press Return. Look for the skill by name. On Linux, open that same path in your file manager.

## Stop updates or resolve a skipped skill

- To stop future updates across devices, mark the skills and choose **Disable auto-sync**. The copies already on your computers remain in place.
- To pause automatic skill checks on this computer, including at Claude startup, run `phd skills auto off` in any Terminal folder. Run `phd skills auto on` to allow them again. To keep the check when Claude starts and have no other, [switch background sync off](05-connect-mac.md#control-background-sync).
- If you used `phd skills remove website-notes`, reinstall it manually when you want it back on that computer.
- A matching folder can join auto-sync. If files differ, run `phd skills status` and review them. Save your work in a separate folder before replacing anything. If you want to keep your local version, leave it in place.
- Auto-sync brings down published changes to your global skills folder. Copies in individual projects stay manual. The computer never uploads a local edit automatically. To send your changes yourself, use **Add skill** or [sync the one skill](#sync-one-skill-in-both-directions). To download a single skill manually, use `phd skills install website-notes --full`.

![Mobile view with two auto-sync badges and the controls to disable future updates](screen%20shots/bulk-mobile.png)

## Let Claude write a skill for you

With phd installed on this computer, ask Claude Code to create or change a skill. It writes the files in `~/.claude/skills`, keeps a copy of every file it replaces, and sends the new version to the library. A file you added to that folder yourself stays on this computer, and Claude tells you its name. The version waits on the **Skills** page until the owner publishes it, and Claude Code loads the skill in its next session. If Claude saves several times before you publish, only the newest version matters. Claude cannot add commands that run when a skill loads, hooks or `allowed-tools` this way: you add those by hand.

**A folder that you wrote yourself and never sent:** Claude saves its files there, sends nothing and names your files. Look at them first: `phd skills sync website-notes --check` names the files and sends nothing. Then send the whole folder once. Replace `website-notes` with your skill’s name.

```sh
phd skills sync website-notes
```

## Sync one skill in both directions

Use this when you changed a skill on this computer, or when you are not sure which copy is newer.

1. Update phd first on this computer: open [Connect](https://phd-engineer-322707862847.asia-south1.run.app/connect) and run its command. This command needs version 0.3.5 or later. Check with `phd --version`.
2. See what would happen. Nothing is changed or sent. Replace `website-notes` with your skill’s name.

```sh
phd skills sync website-notes --check
```

3. Run it.

```sh
phd skills sync website-notes --note "What I changed"
```

- If the dashboard has the newer version, it is downloaded.
- If your copy is newer, it is sent. It waits on the **Skills** page until the owner publishes it.
- If both changed, nothing is touched. Terminal lists the files and the command for each choice.
- Files you added to the folder are sent only if you say yes or add `--add`. If Terminal named files before, only those go. A file you add later is named first.
- If the folder holds a file that looks like a key or password, such as `id_rsa` or `credentials.json`, nothing is sent. Terminal names it. Move it out of the folder and run the command again. Add `--add` only if everybody in the workspace may have it.
- Files you deleted come back, unless you add `--delete`. Once your version without them is sent, they stay away until the owner decides. If the owner turns it down, the next `phd skills update` puts them back.
- If you take a change back after you sent it, that version still waits. Terminal names it. The owner can turn it down with **Reject** on the **Skills** page.
- If you installed the skill without its large files, they stay in the skill when you send a change. A file of yours with the same name replaces one of them only when you say yes.
- If the skill was deleted in the dashboard, the owner can bring it back within 30 days: open **Skills**, then **Deleted**, and choose **Restore**. Then run the command again.

`phd skills sync` without a name only downloads the skills marked for auto-sync.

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
