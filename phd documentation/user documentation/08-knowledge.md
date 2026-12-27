[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Keep decisions, instructions and plans together

Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects), choose **My website**, then open **Knowledge**. Pick a place according to what you want to remember.

| If you have… | Choose | Example |
| --- | --- | --- |
| A decision that should last | Memory | The Contact button opens the existing form. |
| Instructions someone else can follow | Docs | How to send a message |
| A draft, meeting record or checklist | Notes | Phone and laptop test results |
| A future goal | Roadmap | Offer the contact page in a second language |

## Save a decision

1. Choose **Memory** and scroll to **New entry**.
2. Write one short decision and the reason for it. Try “Use the existing contact form. It already sends messages to the right inbox.”
3. Choose **Add to memory**. Look for your sentence in the list.
4. Come back when the decision changes. Correct the old entry so that the two instructions cannot conflict.

![A practice project’s Memory page with a space for a new entry](screen%20shots/memory.png)

**On a Frappe bench**, use the **App** menu to choose where a note belongs. Claude reads the notes of the app it works in, then the notes of the whole bench. Put a decision that holds for every app under **The bench itself**, so that you write it once.

## Write a page of instructions

1. Open **Docs**. Select **For users** for someone using your product or **For developers** for someone building it.
2. Choose **New page**. Give the page a short title, such as **Send a message**.
3. Write the steps in the order someone would do them. Finish with what the person should see. For example, “Choose Contact, fill in the form and press Send. Look for a confirmation.”
4. Choose **Save page**. Reopen the page under the same audience and check that the instructions are complete.

**If you leave before you save**, your words stay in this browser for 30 days. Open the page again, or choose **New page** when you see **A new page is not saved yet**. Then save, or choose **Discard**. If someone else saved the page meanwhile, you see both texts and choose which one stays.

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

1. Open **Docs** and choose the audience. The list under **Pages** follows the folders inside your `phd documentation` folder. Select a folder to open it. Select it again to close it.
2. Choose **Expand all** to see every page, or **Collapse all** to see only the folders. These appear when there are at least two folders.
3. Type a word in **Search pages** to look through titles and folder names together. For example, “sales refund” finds the **Refund** page in the **Sales app** folder.
4. Choose a page. The line above the text shows its folder and when it was last updated.

![Docs for a practice bench, with the Sales app folder open and its Returns folder inside](screen%20shots/docs-folders.png)

**On a Frappe bench**, Docs opens on **The bench itself**. That is where `phd docs sync` puts the pages, in one folder for each app. Use the **App** menu for pages you wrote in the dashboard for a single app.

**Below the pages**, more lists open the same way. **Screenshots** holds the pictures of the user documentation. Under **For developers**, **In the repository** shows the Markdown files found in your code, and **Folders with code and no README** shows what still needs a page. Each folder says how much it holds. On a large project these two lists stop at the first 500 files and the first 200 folders.

## Read a page in full screen

1. Open a saved page and select the **expand** icon on the right, shown as two diagonal arrows. Press **Escape** or the **×** in the corner to return.
2. While writing Markdown, use the **eye** to preview your text or **Side by side** to see your writing and the preview together. Use the expand button for more space.
3. Press **Escape** to leave full screen. Use the pencil to continue writing. If the page has a **Save** button, save your work before leaving the page.

![A Markdown page with headings, steps and a table in full screen](screen%20shots/markdown-reader.png)

## Keep a ZIP copy on your computer

1. Go to **Knowledge → Docs**. Choose the project or the specific app you want. If you cannot see **Download ZIP**, check that at least one page is saved in that selection.
2. Choose **Download ZIP**. The owner's download includes **both audiences** for that selection, even if you are reading a user page. Review the contents before passing the ZIP to someone else.
3. Open Downloads and extract `phd-documentation.zip`. Keep the folders together so pages can find their pictures. A ZIP is a copy from that moment. Download again to get later edits.

## Share only the pages a reader needs

1. To share one page, open it in **Knowledge → Docs**. Choose **Share docs**.
2. Enter the exact email address the reader uses with Google.
3. Under **Pages to share**, choose **Only this page**. For a whole guide choose **User documentation**, **Developer documentation** or **Both audiences**. An audience includes later pages too. Check the project or app selection.
4. Tick **Allow ZIP download of these pages** only if you want a ZIP button in the guest view. Leave it off for online reading. Readers can still copy what they see.
5. Choose **Grant view access**, then **Copy link** beside the reader’s email. Send them the link yourself. There is no automatic email.

![Share docs with a single page selected and the optional ZIP download enabled](screen%20shots/share-access.png)

See [Guest Portal](10-access.md) to check what a reader sees or to stop sharing.

## Read a shared guide

1. Sign in to the **Guest Portal** with the Google email the owner invited.
2. When both audiences are available, choose **For users** or **For developers**.
3. Under **Pages**, select a folder to open it, then choose a title. With several pages, type a word from a title or a folder in **Search pages**. Clear the search to see the folders again.
4. Read the page beside the list or below it on a phone. Choose **Read in full screen** for more room. A link to one page opens it directly.

## Take a note

1. Choose **Notes → New document** for a formatted page. Choose **New markdown note** if you like writing with plain-text headings and lists.
2. Add a title and a short observation. For example, “Phone test — the button was visible, but the form was too wide.”
3. Choose **Create note** the first time. After that the note saves as you type. Choose **Done** when you are finished.
4. Put any work that needs doing on a [board card](02-board.md). A note alone can be easy to overlook.

**All notes** leads back to the list at any time. A note marked **Some words are not saved yet** has words that only this browser knows. Open it and choose **Save now** once you are online.

## Plan a larger goal

1. Choose **Roadmap**. In **A feature or milestone**, enter a goal and choose **Add item**.
2. Leave the goal **Planned** until work begins, then select **In progress**.
3. Break the goal into small tasks on the board. When you have checked the result, change the roadmap item to **Done**.

Keep passwords, access tokens and setup codes out of project notes and instructions.

## See what each computer has received

Open **Knowledge → Docs** at the project level. If you are viewing an individual app, return to the whole project. **Project sync** shows the same reference for every linked computer.

![Two checkouts of the same project, with one paused and the other fully synced](screen%20shots/docs-sync.png)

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

1. Open the Git project you linked in [Connect a computer](05-connect-mac.md). Running `phd setup` inside a Git checkout or linking the checkout creates these folders.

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
5. Run `phd docs sync` in the linked Git folder. Open **Knowledge → Docs**. Choose each audience and check its page. Use **Refresh status** to see the latest device reports.
6. Open the same project on another linked computer. The new pages arrive when you start Claude Code there. Use `phd docs pull` to get them at once.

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

Use `phd pull` to continue a full conversation. Use Git to move source code between computers. Files attached to the project are available from **Files**.

## Handle a conflict or deletion safely

1. Run `phd docs status`. Copy any local text you want to keep to a safe place outside the project.
2. Compare the named file with the page in **Knowledge → Docs**. Older files and conflicting changes cannot silently replace the newer cloud version.
3. To take the cloud versions for **all** conflicts, run `phd docs pull --accept-cloud`. Terminal prints the backup location for files it replaces or removes. Merge any edits you still need into the current pages.
4. Run `phd docs sync` again. Look for **Synced** in Terminal and **Fully synced** in the dashboard.
5. To remove a page, delete its local file and run `phd docs sync`. Review **all** pending removals. Run `phd docs sync --delete` only when you want every listed removal to reach the cloud. The dashboard moves removed pages to the **Bin**. Other computers back up unchanged copies before removing them.

If Git reports a branch change or you have checked out older work, return to the linked branch and review the differences first.

---

[← Previous](07-sessions.md)  ·  [Contents](README.md)  ·  [Next · Store, find and recover files →](09-files.md)
