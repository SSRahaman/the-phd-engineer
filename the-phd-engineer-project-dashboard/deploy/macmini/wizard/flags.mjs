// deploy/macmini/wizard/flags.mjs — the setup wizard's answers turned into setup.sh's flags.
//
// Pure: no file, no process, no network. server.mjs calls it for the summary page and for the run;
// test/run.sh and test/macmini.test.ts call it through the server and directly.
//
// >>> RULE: setup.sh stays the authority. Every check here repeats one of validate_settings() in
// setup.sh so the page can point at the field before anything runs; setup.sh checks again, and a value
// that passes here but not there stops the run with setup.sh's own message. Change both together.
// >>> RESTRICTION: a secret is NEVER put in `args`. Secrets go to `secrets` (NAME → value), which the
// server hands to setup.sh on stdin only when setup.sh asks for that name (--secrets-on-stdin).

/** The names setup.sh's store knows (lib/secrets.sh SECRET_NAMES_KNOWN) that a person may type here. */
export const TYPED_SECRETS = [
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "CLOUDFLARE_TUNNEL_TOKEN",
];
/** Typed here too, but never stored: setup.sh asks for it once, to open the credentials file of a backup (step_restore_check). */
export const PASSPHRASE = "PHD_RESTORE_PASSPHRASE";

// The same patterns as setup.sh and lib/secrets.sh.
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const TOKEN = /^[A-Za-z0-9._@,:/+-]+$/;                       // validate_settings: settings that reach a config file
const SECRET = /^[A-Za-z0-9._~+/=:?@%&,!*-]+$/;               // lib/secrets.sh _secret_value_ok
const KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/]+={0,3}( [A-Za-z0-9._@+-]{1,100})?$/;
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

const str = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * @param {Record<string, unknown>} form  the page's fields by name (see page.html)
 * @param {{ disks: string[], previous?: Record<string, string> }} facts  from `setup.sh facts`: the disks it
 *   listed (a disk not in it is refused) and the settings of the last install (the fixed ones must match)
 * @returns {{ args: string[], secrets: Record<string, string>, errors: { field: string, message: string }[] }}
 */
export function buildPlan(form, facts) {
  const f = (name) => str(form[name]);
  const args = [];
  const secrets = {};
  const errors = [];
  const bad = (field, message) => errors.push({ field, message });
  const previous = facts.previous ?? {};
  // >>> RULE: after the first install the places of the data and the secret store are fixed (setup.sh
  // refuses a change: a new place would start EMPTY, and a new store would make new secrets and sign
  // everyone out). The page shows them locked; this says why if a changed value arrives anyway.
  const fixed = (field, key, value, what, readme = "Move the data to another disk") => {
    if (previous[key] && previous[key] !== value) { bad(field, `${what} is fixed after the first install (README "${readme}").`); return false; }
    return true;
  };
  const secret = (field, name) => {
    const v = f(field);
    if (!v) return;
    if (!SECRET.test(v)) return bad(field, "This has a character a secret here may not hold (a space, a quote, a backslash or #). Paste it again.");
    secrets[name] = v;
  };

  // ── a downloaded backup (setup.sh validate_restore). Without a folder the name is one in Downloads.
  const restores = f("start_with") === "backup";
  if (restores) {
    const at = (name) => (name.includes("/") ? name : `~/Downloads/${name}`);
    const from = f("restore_from"), locked = f("restore_credentials");
    const usable = (file) => /^(~|\/)[^\r\n\0]*\/[^/\r\n\0]+$|^\/[^/\r\n\0]+$/.test(at(file));
    if (!from || !usable(from)) bad("restore_from", "Enter where the backup is, such as ~/Downloads/phd-backup-2026-12-27.tar.gz.");
    else args.push("--restore-from", at(from));
    if (locked && !usable(locked)) bad("restore_credentials", "Enter where the credentials file is, or leave this empty.");
    else if (locked) {
      args.push("--restore-credentials", at(locked));
      const passphrase = typeof form.restore_passphrase === "string" ? form.restore_passphrase : "";
      if (!passphrase || /[\r\n\0]/.test(passphrase)) bad("restore_passphrase", "Type the passphrase that you chose for the credentials file.");
      else secrets[PASSPHRASE] = passphrase;
      const take = ["google", "github", "emails"].filter((k) => f(`restore_${k}`) === "on");
      if (take.length) args.push("--restore-settings", take.join(","));
    }
    // An installed Mac has data, and the person at this page is the only one who can say that it may go.
    if (previous.DB) {
      if (f("replace_data").toLowerCase() !== "replace") bad("replace_data", "This Mac has a dashboard already. Type the word replace, or start without a backup.");
      else args.push("--replace-data");
    }
  }

  // ── sign-in. Email and password is on at first in the app (the owner can switch ways in on and off in
  //    Access → Sign-in); Google and GitHub are added by a client id.
  for (const p of ["google", "github"]) {
    if (f(`${p}_on`) !== "on") continue;
    if (restores && f("restore_credentials") && f(`restore_${p}`) === "on") { bad(`${p}_client_id`, "This sign-in comes from the credentials file. Turn it off here, or there."); continue; }
    const id = f(`${p}_client_id`);
    if (!id) bad(`${p}_client_id`, "Paste the client id, or turn this sign-in off.");
    else if (!TOKEN.test(id)) bad(`${p}_client_id`, "A client id holds only letters, digits and . _ @ , : / + -");
    else args.push(`--${p}-client-id`, id);
    secret(`${p}_client_secret`, `${p.toUpperCase()}_OAUTH_CLIENT_SECRET`);
  }
  const emails = f("allowed_emails").replace(/\s+/g, "");
  if (emails) {
    if (!emails.split(",").every((e) => EMAIL.test(e)) || !TOKEN.test(emails)) bad("allowed_emails", "Write email addresses separated by commas.");
    else args.push("--allowed-emails", emails);
  }

  // ── database. SQLite (no server) or PostgreSQL (Homebrew's, run by launchd). Fixed after the first
  // install, as setup.sh fixes it: a new database would start EMPTY beside the old one.
  const db = f("db") || previous.DB || "postgres";
  if (db !== "sqlite" && db !== "postgres") bad("db", "Choose SQLite or PostgreSQL.");
  else if (fixed("db", "DB", db, "The database", "Move the data")) args.push("--db", db);

  // ── where the data lives: this Mac or one of the disks setup.sh listed.
  const choice = f("objects") || previous.OBJECTS || "fs";
  const objects = choice === "ssd" ? "fs" : choice === "utho" ? "s3" : choice;
  fixed("objects", "OBJECTS", objects, "File storage", "Move the data");
  if (choice === "ssd" && (!f("files_disk") || f("files_disk") === "mac")) {
    bad("files_disk", "Connect an external SSD and select its volume.");
  }
  for (const [field, flag] of [["db_disk", "--db-disk"], ["files_disk", "--files-disk"], ["backups_disk", "--backups-disk"]]) {
    if (field === "files_disk" && objects !== "fs") continue;
    const d = f(field) || "mac";
    if (d !== "mac" && !facts.disks.includes(d)) { bad(field, "That disk is not connected any more. Connect it and reload, or choose this Mac."); continue; }
    if (!fixed(field, field.toUpperCase(), d, "Where this lives")) continue;
    args.push(flag, d);
  }

  // ── file storage.
  if (objects === "s3") {
    args.push("--objects", "s3");
    const bucket = f("s3_bucket");
    const region = choice === "utho" ? "" : f("s3_region");
    const endpoint = choice === "utho" ? "https://innoida.utho.io" : f("s3_endpoint");
    if (previous.OBJECTS === "s3" && (previous.S3_ENDPOINT || "") !== endpoint) bad("objects", "Migrate the files before changing endpoints.");
    fixed("s3_bucket", "S3_BUCKET", bucket, "The bucket", "Move the data");
    if (choice === "utho" && previous.OBJECTS !== "s3") {
      if (!f("s3_access_key_id")) bad("s3_access_key_id", "Enter the Utho access key ID.");
      if (!f("s3_secret_access_key")) bad("s3_secret_access_key", "Enter the Utho secret access key.");
    }
    if (!bucket || !TOKEN.test(bucket)) bad("s3_bucket", "The bucket's name.");
    else args.push("--s3-bucket", bucket);
    if (!region && !endpoint) bad("s3_region", "A region (AWS), or an endpoint address for another service.");
    if (region) { if (TOKEN.test(region)) args.push("--s3-region", region); else bad("s3_region", "A region looks like eu-west-1."); }
    if (endpoint) { if (/^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?\/?$/.test(endpoint)) args.push("--s3-endpoint", endpoint); else bad("s3_endpoint", "The endpoint must start with https://"); }
    secret("s3_access_key_id", "AWS_ACCESS_KEY_ID");
    secret("s3_secret_access_key", "AWS_SECRET_ACCESS_KEY");
  } else if (objects === "gcs") {
    const bucket = f("gcs_bucket"), file = f("gcs_credentials");
    args.push("--objects", "gcs");
    if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes("..")) bad("gcs_bucket", "Enter the bucket name without gs://.");
    else if (fixed("gcs_bucket", "GCS_BUCKET", bucket, "The bucket", "Move the data")) args.push("--gcs-bucket", bucket);
    if (file && /^\/[^\r\n\0]+\.json$/.test(file)) args.push("--gcs-credentials", file);
    else if (file || previous.OBJECTS !== "gcs") bad("gcs_credentials", "Enter the absolute path to a trusted Google credentials JSON file.");
  } else if (objects === "fs") args.push("--objects", "fs");
  else bad("objects", "Choose this Mac, an external SSD or a storage provider.");

  // ── how to reach it.
  const proxy = f("proxy") || "tailscale";
  if (!["tailscale", "tunnel", "caddy"].includes(proxy)) bad("proxy", "Choose Tailscale, Cloudflare Tunnel or Caddy.");
  args.push("--proxy", proxy);
  if (proxy !== "tailscale") {
    const domain = f("domain").toLowerCase();
    if (!HOST.test(domain)) bad("domain", "An address like phd.example.com.");
    else args.push("--domain", domain);
  }
  if (proxy === "caddy") {
    const acme = f("acme_email");
    if (!EMAIL.test(acme) || !TOKEN.test(acme)) bad("acme_email", "An email address for Let's Encrypt.");
    else args.push("--acme-email", acme);
  }
  if (proxy === "tunnel" && f("tunnel_token")) {
    args.push("--tunnel-token-stdin");
    secret("tunnel_token", "CLOUDFLARE_TUNNEL_TOKEN");
  }

  // ── remote control of this Mac (off unless chosen; setup.sh checks for Tailscale).
  const rl = f("remote_login") || "leave";
  if (rl === "on" || rl === "off") args.push("--remote-login", rl);
  else if (rl !== "leave") bad("remote_login", "Choose leave, on or off.");
  const key = f("authorized_key").replace(/\s+/g, " ");
  if (key) {
    if (!KEY.test(key)) bad("authorized_key", "Paste one PUBLIC key, the line from a .pub file, such as ssh-ed25519 AAAA… phone");
    else args.push("--authorized-key", key);
  }
  const ss = f("screen_sharing") || "leave";
  if (ss === "on" || ss === "off") args.push("--screen-sharing", ss);
  else if (ss !== "leave") bad("screen_sharing", "Choose later, on or off.");

  // ── advanced.
  const port = f("port");
  if (port) {
    const n = Number(port);
    if (!/^\d+$/.test(port) || n < 1024 || n > 65000) bad("port", "A number between 1024 and 65000.");
    else args.push("--port", port);
  }
  const store = f("secrets") || "keychain";
  if (store !== "keychain" && store !== "file") bad("secrets", "Choose the System keychain or a root-only file.");
  else if (fixed("secrets", "SECRETS", store, "Where the secrets are kept")) args.push("--secrets", store);

  return { args, secrets, errors };
}

/** The command as you would type it: every argument shell-quoted, so it can be copied and run. */
export function commandLine(args) {
  const q = (a) => (/^[A-Za-z0-9._@,:/+=-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
  return ["bash", "deploy/macmini/setup.sh", ...args].map(q).join(" ");
}
