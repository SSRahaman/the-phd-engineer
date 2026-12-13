# Start here — The PhD Engineer (for everyone, no coding needed)

This is your **big-brain dashboard**: a place that indexes your code and holds your
plans, notes and docs, so Claude understands your project quickly. You do **not** need to know
programming, a terminal, or "npm" to run it.

---

## Run it on your own Mac (easiest — 2 steps)

1. **Double-click `setup.command`** (once). It installs everything for you.
   - If your Mac says *"cannot be opened"*, right-click the file → **Open** → **Open**.
   - If it says Node.js is missing, it will tell you exactly what to download from
     [nodejs.org](https://nodejs.org) — click the green **LTS** button, install, and
     double-click `setup.command` again.
2. **Double-click `start.command`.** Your dashboard opens in your browser at
   `http://127.0.0.1:4319`. Keep that little black window open while you use it;
   close it to stop.

That's it. Everything is saved on your computer in the `data` folder.

---

## Connect Claude (so the AI can read your project and keep it up to date)

1. In the dashboard, click **API keys** in the sidebar → type a name → **Create**.
2. **Copy the key it shows** (it's shown only once).
3. Install the skill and paste the key when asked:
   ```
   npm install -g the-phd-engineer
   ```
   It will ask for your **Dashboard URL** (`http://127.0.0.1:4319`) and your **API key**.
   Not in a terminal person? After installing, just run `npx the-phd-engineer setup`
   any time to (re)connect.
4. It prints one line to give Claude Code the tools — copy-paste that line. Done.

---

## Put your data on an external SSD (if your Mac is low on space)

Everything lives in the `data` folder. To keep it on an SSD instead:

1. Copy the `data` folder onto your SSD.
2. Open `phd.config.json` (create it next to `package.json` if it's missing) and set:
   ```json
   { "dataDir": "/Volumes/YourSSD/phd-data" }
   ```
3. Restart with `start.command`. **Backup = copy that folder. Restore = copy it back.**
   Your whole workspace is portable and shareable.

---

## Host it for your team (a cloud server or shared machine)

The dashboard runs anywhere Node.js runs.

- Copy this folder to the server, run `setup.command` (or `npm install && npm run build`).
- Start it open to the network:  `npm run start:host`  (listens on all interfaces).
- Put it behind HTTPS (a reverse proxy like Caddy/Nginx handles the certificate).
- Each person creates their own **API key** on the **API keys** page and connects
  their Claude to your server's URL (e.g. `https://phd.yourteam.com`).
- Bigger setups can point at a cloud database + object store — that chooser (Postgres/
  MySQL/MariaDB/MongoDB + MinIO/Google Cloud Storage) arrives in the setup wizard.

> On Windows or Linux there are no `.command` files — open a terminal in this folder and
> run `npm install` then `npm start`. Same result.

---

## Trouble?

- **Browser didn't open** → type `http://127.0.0.1:4319` into it yourself.
- **"Port in use"** → set a different one: it reads the `PORT` you give it.
- **Claude can't connect** → make sure the dashboard is running, then re-run
  `npx the-phd-engineer setup` and check the URL + key.
