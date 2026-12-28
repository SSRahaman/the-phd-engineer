[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Track a task from idea to approval

Open [Projects](https://phd-engineer-322707862847.asia-south1.run.app/projects) → **My website → Board**. You can also open [Boards](https://phd-engineer-322707862847.asia-south1.run.app/boards) and choose a project. A **card** is one piece of work. Its **lane** is the column showing how far it has progressed.

![A board with its five lanes. Three cards still need work, one waits in UAT for your check and one is Done.](screen%20shots/board.webp)

## How many cards still need work?

**All**, **Tasks** and **Bugs** count cards in **To do**, **Working on it** and **Testing**. Each lane shows how many cards it holds. A long lane shows its first 50 cards. The button at the bottom, for example **Show 50 more**, adds the next ones. Search looks through all of them. You can still find and open cards in **UAT** and **Done**.

For example, with 14 cards in Done and one bug in Testing, you see **All 1**, **Tasks 0**, **Bugs 1**. Move the bug to UAT and all three numbers become zero. Choose **Request rework** and the bug counts again.

## See changes from Claude

Your own changes show at once. Changes from Claude or another device show when you come back to the board from another tab or app. The board checks at most once every 30 seconds.

Choose **Refresh** beside **Search cards** to check immediately. Your search and filters stay in place. If the refresh fails, the last board stays on screen. Check your connection and choose **Refresh** again.

The **Back** button of your browser shows the board as it is now, with the cards where you put them. **Home** shows the present number of cards that wait for you.

Other pages work the same way. Come back to the page, or reload it in your browser, to see what is new. An open page that nobody uses asks the server for nothing, which keeps the hosting bill low.

This works in your browser even when background sync on your laptop is off.

## Write a useful card

1. Open the **Board** tab of the project.
2. At the bottom of **To do**, choose **Add card**.
3. Type `Add a Contact button` in **Card title**.
4. Choose **No type** and pick **Task** for new work, or **Bug** for something broken.
5. Choose **Add card**. The next title can be typed at once. To stop, press **Esc** or choose **Cancel**.

![The form of a new card, with a title, the type Task and the button Add card](screen%20shots/card-form.webp)

Then write a result you can check. Claude reads it before it starts.

1. Choose the card to open it.
2. Under **Description**, choose **Add description**. If there is a text already, choose **Edit**.
3. Write what should happen when the work is finished, as in the example below.
4. Choose **Save description**.

> On a phone and a laptop, pressing Contact should open the contact form. The form should have a clearly visible Send button.

A description that Claude wrote opens in the same editor. Its lists, tables and check boxes look there as they do on the card, and they stay when you save. To tick a box, choose **Edit**, click the box and choose **Save description**.

**“Not saved yet.”** What you type in a card stays in this browser until you save it. It is still there after you close the card, reload the page or lose the connection. Open the card again and choose **Save description**, or **Discard** to throw your words away. The same is true for the title, the tags, a new card and what you write under **Review**. If somebody deletes the card that you have open, it closes and a message says so. Restore it from the **Bin**, and your words are in it again.

Unsaved words are kept for **30 days**, only in this browser and only for your account. Save them before you go on at another computer.

**“Someone changed the description after you began.”** Claude or another device saved a new text while you were typing, so yours was not saved. Open **See the other text** and compare. Choose **Keep my text** and save, or **Use the other text** to drop yours. To have both, copy what you need from the other text into yours first. For the title and the tags the buttons are **Save mine** and **Use the other**.

![The description of a card with two texts: the one Claude saved and your own, with the buttons Keep my text and Use the other text](screen%20shots/other-text.webp)

## Follow the work

Move the card to the next lane as the work goes on.

| Lane | What to do |
| --- | --- |
| To do | Decide what success looks like. |
| Working on it | Make the change yourself or [give Claude the task](06-work-with-claude.md). |
| Testing | Try the feature and record what passed and failed. |
| UAT | Review it yourself. UAT means user acceptance testing. |
| Done | Keep the finished card as a record. |

Moving a card records progress. It does not change your website or start Claude.

### Move a card

- **With the mouse:** drag the card and let go over the lane you want. The other cards make room where it will lie.
- **With the keyboard:** press **Tab** until the card is marked, then **Space** to pick it up. The arrow keys move it up and down in its lane, or to the lane beside it. Press **Space** again to put it down, or **Esc** to leave it where it was. A screen reader says the place at each step, for example “Place 3 of 8 in To do.”
- **On a phone or tablet:** use the lane menu on the card, the button with two arrows. A finger that is dragged scrolls the board.
- **In the open card:** change **Lane**.

![The card Add a Contact button on its way from To do to Working on it](screen%20shots/move-card.webp)

![A card on a phone: the button with two arrows, and the lane menu that it opens](screen%20shots/move-card-phone.webp)

You can move a card while **Tasks**, **Bugs** or a search hides some of the others. It goes right below the card you see above it.

**“The card was put back where it was.”** The move was not saved. If the message names the connection, check it first. Then move the card again.

## Approve it or ask for a correction

1. Open the card in **UAT**.
2. Scroll down to **History** and read the note from Claude. It says how to check the result.
3. Try the actual result.
4. If it is right, choose **Accept**. The card moves to **Done**.
5. If something fails, write what happened in the box under **Review**, for example “On my phone the last column is cut off.”
6. Choose **Request rework**. The card returns to **Working on it**. Claude sees your words with the next message you send it.

![A card in UAT, with the box under Review, its buttons and the note from Claude under History](screen%20shots/check-card.webp)

To just leave a comment, use **Save feedback**. To bring back completed work, open it in **Done**, choose **Reopen**, write the reason and choose **Reopen into To do**.

**Can’t find the card?** Select **All**, clear **Search cards** and check the other lanes. The **History** inside a card shows recent moves.

**Who did it?** Each line of **History** says so at its right end: **You**, **Claude**, or the name of a colleague. [See who did something](10-access.md#see-who-did-something) says where else you find this.

---

[← Previous](01-start.md)  ·  [Contents](README.md)  ·  [Next · Use different GitHub accounts for different projects →](03-github.md)
