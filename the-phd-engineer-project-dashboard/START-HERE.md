# Start here — The PhD Engineer

One place that remembers everything about your projects — what is being worked on, what was
decided, what Claude did — and shows it on any device. This page gets you from nothing to a
working dashboard on Google Cloud. No programming needed; you copy a few lines. For the full
walk-through in everyday words, see the [plain-language guide](../GUIDE.md).

---

## 1. Put it online (about ten minutes)

You need a Google account and a Google Cloud project with billing turned on.

1. Open **[deploy/README.md](deploy/README.md)** and press **Open in Cloud Shell**. A terminal
   opens in your browser with this project already in it — nothing to install.
2. Run this line. Put in the ID of your project, not its name, and a region such as `europe-west1`:
   ```sh
   ./deploy/deploy.sh --project YOUR-PROJECT --region YOUR-REGION
   ```
3. It shows what it will make and asks **Create what is missing and deploy?** Type `y` and press
   Return.
4. Wait for **Done**. It prints two things — keep them:
   - the **address** of your dashboard
   - a **setup code**

Everything it needs is created for you: the database, the file storage, the passwords the app
keeps for itself, and a nightly clean-up. Running the same line again later updates the app; it
never deletes your data.

**Or on your own Mac mini**, with no cloud bill, opened from your phone over Tailscale:
`bash deploy/macmini/setup.sh` — the steps are in **[deploy/macmini/README.md](deploy/macmini/README.md)**.

## 2. Make it yours

1. Open the address.
2. Type the setup code, your name, your email and a password. You are now the owner. The code is
   used up.
3. To let someone else in, open **Access → People** and choose **Invite person**. Type their email
   address, choose **Create invitation**, then **Copy link**, and send them the link yourself.

## 3. Connect your computer

On each computer where you use Claude Code, open **Connect** in the dashboard. It shows four commands,
each in a grey box with a button that copies it. Paste them into Terminal one after the other:

1. The command under **Download and install on macOS or Linux** gets `phd`, the small helper. You need
   no copy of this repository.
2. The command under **Keep phd available in every new Terminal window** says nothing, and that is
   right.
3. The command under **Sign in to this dashboard** shows a short code and opens a page in your
   browser. Check that the code is the same there and choose **Approve**. No password or key is ever
   typed into Terminal.
4. The command under **Set up Claude Code** adds the skill, the tools and the sync to Claude Code.

Then, in each project's folder:

```sh
phd link
```

From now on Claude Code gets that project's rules (its SOP) at the start of every session, after
every clean-up of its memory, and with every message — and each conversation is saved to the
dashboard as it happens.

The [plain-language guide](../GUIDE.md#4-connect-each-computer-you-use) shows each of these steps with
a picture.

## 4. Use it from your phone

Open the same address on a phone or tablet and sign in. You can read every board and every Claude
session, leave feedback on a card, accept finished work, and delete files — the layout adapts.
Add it to your home screen from the browser's menu to open it like an app.

## 5. Day to day

- **Board** — every piece of work is a card, marked *task* or *bug*. Claude moves it along; only
  you move it to **Done**.
- **Sessions** — every Claude Code conversation from every computer. To continue one on another
  computer: `phd pull`, then the `claude --resume …` line it prints.
- **Files** — every picture or file that was pasted or uploaded, by project. Delete what you do
  not need; pasted files nothing uses any more are removed automatically after 30 days (change
  that in **Settings → Files**).
- **Skills** — Claude's skills, kept in one place for every computer. Drop a skill's folder on the
  page to add it; when Claude or a computer sends a new version it waits until you press
  **Update all**.
- **Bin** — almost anything you delete can be put back from here.

## 6. Coming from the old version that ran on your computer?

Your old data is in its `data` folder. One command copies it into the new dashboard — projects,
boards, cards, notes and files. Old tasks and issues become cards. Ask whoever set up the
deployment to run it (it needs access to the Google Cloud project):

```sh
npm run import-sqlite -- --db ./data/phd.db --objects ./data/objects --dry-run
```

`--dry-run` only shows what would be copied. Run it again without it to do the copy.

---

## Trouble?

- **Settings → Cloud** checks the whole installation (database, storage, schedule). Where it says
  **Needs attention**, it also says what to do.
- **`phd doctor`** on a computer checks its connection and prints the fix for each problem.
- **Lost the setup code before using it?** The deploy README shows how to read it again.
- **Never paste a token or password into a chat, a card or a note.** If one leaks, revoke it under
  **Access** and make a new one.
