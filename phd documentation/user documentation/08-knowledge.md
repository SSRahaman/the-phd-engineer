[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Keep decisions, instructions and plans together

Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects), choose **My website**, then open **Knowledge**. On a phone, swipe the row below the name of the project sideways to find it. Pick a place according to what you want to remember.

| If you have… | Choose | Example |
| --- | --- | --- |
| A decision that should last | Memory | The Contact button opens the existing form. |
| Instructions someone else can follow | Docs | How to send a message |
| A draft, meeting record or checklist | Notes | Phone and laptop test results |
| A future goal | Roadmap | Offer the contact page in a second language |

## Save a decision

1. Choose **Memory**.
2. Under **New entry**, write one short decision and the reason for it. Try “Use the existing contact form. It already sends messages to the right inbox.”
3. Choose **Add to memory**. Your sentence is now in the list below.

![The Memory of a project with a new entry typed and the button Add to memory](screen%20shots/memory-entry.webp)

An entry cannot be changed. When a decision changes, add the new one and choose the bin beside the old one, so that the two cannot conflict. The old entry moves to **Removed** at the end of the page. You can restore it there.

**On a Frappe bench**, use the **App** menu to choose where a note belongs. Claude reads the notes of the app it works in, then the notes of the whole bench. Put a decision that holds for every app under **The bench itself**, so that you write it once.

## Write a page of instructions

1. Open **Docs**. The menu below the box **Project sync** says **For developers**. Open it and choose **For users** when the page is for someone who uses your product.
2. Choose **New page**.
3. Type a short title. Below it, write the steps in the order someone would do them. Finish with what the person should see.
4. Choose **Save page**. The page is now in the list under **Pages**. Read it once more and check that the instructions are complete.

![A new page for users with its title, three steps and the button Save page](screen%20shots/docs-new-page.webp)

**If you leave before you save**, your words stay in this browser for 30 days. Open **Docs** or the page you were changing again, and they are there. If you opened another page meanwhile, you see **A new page is not saved yet**. Choose **New page** to go on. Then save, or choose **Discard**.

**To change a page later**, open it and choose the pencil to the right of its title. Finish with **Save page**.

**If someone else changed the page meanwhile**, your text is not saved yet, and a box says so. **See the other text** shows theirs. **Use the other text** drops yours. To keep yours, choose **Keep my text**, then **Save page** once more. It takes the place of theirs.

**To format a page, type these signs.** The preview shows the result. Only a link to another page keeps its brackets there. It works after you choose **Save page**.

| Type this | To get |
| --- | --- |
| `# Title` | A heading. Use `##` for a smaller one |
| `**Save**` | **Save** in bold |
| `*Working on it*` | *Working on it* in italics. It can stand inside bold text |
| `1. First step` | A numbered step. Use `-` for a bullet |
| `[Refunds](returns/01-refund.md)` | A link that opens another page. See [Link one page to another](#link-one-page-to-another) |
| `> Keep a copy` | A quote or a remark. Put three spaces before the `>` to keep it inside a numbered step |

## Find a page in its folder

1. Open **Docs** and go to the list below the box **Project sync**.
2. The menu above the list says **For developers**. For the pages that users read, open it and choose **For users**. The list under **Pages** follows the folders inside your `phd documentation` folder.
3. Select a folder to open it, then select a page. The line above the text shows its folder and when it was last updated. Select the folder again to close it.
4. To find a page, type a word in **Search pages**. It looks through titles and folder names together. For example, “orders refund” finds the page **Refund** in the folder **Orders**.

![The user pages of a project, with the folder Orders open and one of its pages shown](screen%20shots/docs-read.webp)

**Expand all** shows every page, and **Collapse all** shows only the folders. They appear when there are at least two folders.

**On a Frappe bench**, Docs opens on **The bench itself**. That is where `phd docs sync` puts the pages, in one folder for each app. Use the **App** menu for pages you wrote in the dashboard for a single app.

**Below the pages**, more lists open the same way. **Screenshots** holds the pictures of the user documentation. Under **For developers**, **In the repository** shows the Markdown files found in your code, and **Folders with code and no README** shows what still needs a page. Each folder says how much it holds. On a large project these two lists stop at the first 500 files and the first 200 folders.

## Read a page in full screen

1. Open a saved page and select the icon with two diagonal arrows on the right.
2. To return, press **Escape** or choose the **×** in the corner.

![A page in full screen with headings, steps and a table, and the × that closes it](screen%20shots/docs-full-screen.webp)

**Press a picture to see it large.** On a phone, move it sideways with your finger. The **×** brings you back to the page. It works in notes and in the description of a card too.

While you write Markdown, use the **eye** to preview your text or **Side by side** to see your writing and the preview together. The two arrows give you more space here too. Press **Escape** to leave full screen, and use the pencil to continue writing. If the page has a **Save** button, save your work before you leave.

## Keep a ZIP copy on your computer

1. Go to **Knowledge → Docs**. Choose the project or the specific app you want. If you cannot see **Download ZIP**, check that at least one page is saved in that selection.
2. Choose **Download ZIP**. The owner's download includes **both audiences** for that selection, even if you are reading a user page. Review the contents before passing the ZIP to someone else.
3. Open Downloads and extract `phd-documentation.zip`. Keep the folders together so pages can find their pictures. A ZIP is a copy from that moment. Download again to get later edits.

## Share only the pages a reader needs

1. Open **Knowledge → Docs**. To share one page, open that page first. Then choose **Share docs**.
2. Enter the exact email address the reader uses with Google.
3. Under **Pages to share**, choose **Only this page**. For a whole guide choose **User documentation**, **Developer documentation** or **Both audiences**. An audience includes later pages too. Check the project or app selection.
4. Choose **Grant view access**. The reader now stands below, under **People with access**.
5. Choose **Copy link** beside the reader’s email. Send them the link yourself. There is no automatic email.

![The window Share docs with an email address, the pages to share, and one reader with Copy link](screen%20shots/share-docs.webp)

Before step 4, tick **Allow ZIP download of these pages** only if you want a ZIP button in the guest view. Leave it off for online reading. Readers can still copy what they see.

If the window says **Enable Google sign-in to share**, open **Access → Sign-in**. It says there how to turn Google on.

See [Guest Portal](10-access.md) to check what a reader sees or to stop sharing.

## Read a shared guide

1. Sign in to the **Guest Portal** with the Google email the owner invited.
2. If you see a menu that says **For developers**, two sets of pages are shared with you. For the pages that users read, open it and choose **For users**. Without the menu, there is only one set.
3. Under **Pages**, select a folder to open it, then choose a title. With several pages, type a word from a title or a folder in **Search pages**. Clear the search to see the folders again.
4. Read the page beside the list or below it on a phone. Choose **Read in full screen** for more room. A link to one page opens it directly.

## Take a note

1. Choose **Notes → New document** for a formatted page. Choose **New markdown note** if you like writing with plain-text headings and lists.
2. Add a title and a short observation. For example, “Phone test — the button was visible, but the form was too wide.”
3. Choose **Create note** the first time. After that the note saves as you type. Choose **Done** when you are finished.
4. Put any work that needs doing on a [board card](02-board.md). A note alone can be easy to overlook.

**All notes** leads back to the list. A note without a title is called **Untitled** there. A note marked **Some words are not saved yet** has words that only this browser knows. Open it and choose **Save now** once you are online.

**A red line above the title** says why the note is not saved, for example which page of it is too long. The line stays until the note is saved, and nothing you wrote is lost meanwhile. Shorten that page, or move a part of it to a new one with **Add page**.

**A tag** is taken when you press Return, and when you go on to another field. A note takes up to 20 tags and 20 tabs, and a tab up to 200 pages. When one of them is full, the page says so where the button was.

## Plan a larger goal

1. Choose **Roadmap**. In **A feature or milestone**, enter a goal and choose **Add item**.
2. Leave the goal **Planned** until work begins, then select **In progress**.
3. Break the goal into small tasks on the board. When you have checked the result, change the roadmap item to **Done**.

Claude can add goals too. Leave the page for another tab or app for more than half a minute, and they are there when you come back.

Keep passwords, access tokens and setup codes out of project notes and instructions.

## See what each computer has received

Open **Knowledge → Docs** at the project level. If you are viewing an individual app, return to the whole project. **Project sync** shows the same reference for every linked computer.

![Two computers with the same project, one marked offline and the other fully synced](screen%20shots/docs-sync.webp)

| What you see | What it means |
|---|---|
| Cloud docs | The most recent cloud page, screenshot or removal time |
| Local docs | The last reported file change on this computer |
| Context | When the computer last saved a new copy of the dashboard context |
| Fully synced | At its last recent check, both the documentation and context matched the cloud |
| Cloud changed | The dashboard has a newer version. Wait for the next check. |
| Pending | Check for local changes and run `phd context sync` |
| Review needed | Read the file name and reason. Both versions are kept for you to compare. |
| No recent report | This computer has not reported in the last 3 minutes. That is normal while nobody works there: it reports while you use Claude Code in this project. Run `phd context sync` inside the linked project for a fresh report. |
| Marked offline | Choose **Resume device** when you want it to reconnect |

The last check shows when the agent compared the two copies. Two identical files can have different dates. The agent also checks their contents.

## Write pages in your folder

1. Open the Git project you linked in [Connect a computer](05-connect-mac.md). Linking the project made these folders there. Is one missing? Run `phd setup` in the project folder, and it comes back.

```text
phd documentation/
  dev documentation/
  user documentation/
    screen shots/
```

2. Save `overview.md` in **dev documentation**. Start it with `# Overview`. Explain how the feature works and how to test it.
3. Save `send-a-message.md` in **user documentation**. Start with `# Send a message`. Explain each click. Save a picture in **screen shots** as `contact.png`. In the user page, insert `![Contact form](screen%20shots/contact.png)`.
4. Have many pages? Put them in folders. Use one folder for each app or topic, and folders inside those if you need them:

```text
phd documentation/
  user documentation/
    README.md                  read first
    sales_app/
      README.md
      01-first-order.md
      02-quotations.md
      returns/
        01-refund.md
    stock_app/
      README.md
      01-receive-goods.md
```

   The dashboard shows the same folders and writes `sales_app` as **Sales app**. Pages follow their file names, so start a name with `01-`, `02-` to set the order. `README.md` always comes first in its folder.
5. Run `phd docs sync` in the linked Git folder. Terminal says **Synced** and how many files were uploaded.
6. Look for **Not sent to the dashboard** below it. Each line names a file that stays on your computer, and why. A page needs a name that ends in `.md`, a picture belongs in **screen shots**, and a name cannot have `?` or `:`. Rename or move the file, then run the command again.
7. Open **Knowledge → Docs**. Check the page under **For developers**, then the one under **For users**. **Refresh status** shows the latest report of each computer.
8. Open the same project on another linked computer. The new pages arrive when you start Claude Code there. Use `phd docs pull` to get them at once.

![Terminal after phd docs sync with three files under Not sent to the dashboard, each with the reason](screen%20shots/docs-not-sent.webp)

Use Markdown text and PNG, JPEG, GIF or WebP screenshots. Keep each page under 100,000 characters and each picture under 5.5 MB. A larger file is left out and named, and the others still sync. Remove sensitive details from pictures first.

## Link one page to another

A link saves the reader a search. Write the words to press in square brackets, and the file to open in round brackets, with no space between them.

| You write this in `sales_app/01-first-order.md` | It opens |
| --- | --- |
| `[Refunds](returns/01-refund.md)` | A page in a folder beside this page |
| `[Receive goods](../stock_app/01-receive-goods.md)` | A page in another folder. `../` means one folder up |
| `[Stock app](../stock_app/)` | The `README.md` of that folder |
| `[Who can do this](returns/01-refund.md#who-can-do-this)` | One heading on a page. Write it in small letters, with `-` for each space |

Write `%20` for a space in a file name: `[Help](Get%20help.md)`. A page you made with **New page** has no file name. Open it, copy the letters after `page=` in the web address, and use them like this: `[Refunds](page-LETTERS.md)`. From a page inside a folder, start with `../` for each folder. The link works in the dashboard, for guests, in your editor and in the ZIP.

1. Open the page in **Knowledge → Docs** and press the link. The other page opens, and the list shows where it is.
2. Press **Back** in your browser to return.

If you still see the brackets on the saved page, the file was not found. Check the folder and the spelling. A guest who may not open the other page sees the words without a link.

## Get the rest of your project context

`phd context sync` refreshes the local context and syncs documentation. `phd context show` lets you read the last downloaded copy even when you are offline. It includes the SOP, prompt, cards, decisions, notes, plans, related projects, code reports, recent activity, and file and session listings. Edit those records in the dashboard or with Claude’s dashboard tools. Treat the private snapshot as a copy for reading.

Use `phd sessions` to [continue a full conversation](07-sessions.md#open-an-earlier-conversation-again). Use Git to move source code between computers. Files attached to the project are available from **Files**.

## Handle a conflict or deletion safely

1. Run `phd docs status`. It names each file that needs a decision, and says what to do. Copy any local text you want to keep to a safe place outside the project.
2. Compare the named file with the page in **Knowledge → Docs**. Older files and conflicting changes cannot silently replace the newer cloud version.
3. To take the cloud versions for **all** conflicts, run `phd docs pull --accept-cloud`. Terminal prints the backup location for files it replaces or removes. Merge any edits you still need into the current pages.
4. Run `phd docs sync` again. Look for **Synced** in Terminal and **Fully synced** in the dashboard.
5. To remove a page, delete its local file and run `phd docs sync`. Review **all** pending removals. Run `phd docs sync --delete` only when you want every listed removal to reach the cloud. The dashboard moves removed pages to the **Bin**. Other computers back up unchanged copies before removing them.

If Git reports a branch change or you have checked out older work, return to the linked branch and review the differences first.

---

[← Previous](07-sessions.md)  ·  [Contents](README.md)  ·  [Next · Store, find and recover files →](09-files.md)
