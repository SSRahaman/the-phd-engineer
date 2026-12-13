import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/*
  How to RESET a forgotten MariaDB/MySQL root password — a GUIDE, not an action.

  >>> WHY guidance, not a gated run: a reset needs `sudo`, stops the database, and briefly starts it
  in `--skip-grant-tables` (auth OFF — a security-sensitive mode). The command runner never sudos and
  never runs interactive multi-process flows, and doing this for the user would be reckless. So we
  DETECT the install (read-only) and hand back the exact, copy-pasteable steps for THIS machine —
  the user runs them in their own terminal. It pairs with the Restore panel's DB-root-password field.
*/

export interface ResetStep { n: number; title: string; cmd?: string; sql?: string; note?: string }
export interface DbResetGuide { platform: string; manager: string; steps: ResetStep[]; caution: string }

const NEW = "YOUR_NEW_PASSWORD";
const which = async (cmd: string): Promise<string | null> => {
  try { const { stdout } = await run("which", [cmd], { timeout: 4000 }); return stdout.trim() || null; } catch { return null; }
};
const brewHasMaria = async (): Promise<boolean> => {
  try { const { stdout } = await run("brew", ["services", "list"], { timeout: 8000 }); return /\bmariadb\b|\bmysql\b/i.test(stdout); } catch { return false; }
};
/**
 * The server's REAL data directory — CRITICAL for the reset: `mariadbd-safe` without an explicit
 * `--datadir` defaults to the parent (e.g. .../var, which has no `mysql` system schema), so
 * `FLUSH PRIVILEGES` fails ("Table 'mysql.db' doesn't exist") and `ALTER USER` is blocked. We take
 * what the server itself reports (`mariadbd --help --verbose`), falling back to Homebrew's default.
 */
const dataDir = async (): Promise<string | null> => {
  const bin = (await which("mariadbd")) || (await which("mysqld"));
  if (bin) {
    try {
      const { stdout } = await run(bin, ["--verbose", "--help"], { timeout: 12000, maxBuffer: 8 * 1024 * 1024 });
      const m = stdout.match(/^datadir\s+(\S+)/m);
      if (m) return m[1].replace(/\/+$/, "");
    } catch { /* fall through */ }
  }
  try { const { stdout } = await run("brew", ["--prefix"], { timeout: 4000 }); const p = `${stdout.trim()}/var/mysql`; if (p.length > 6) return p; } catch { /* ignore */ }
  return null;
};

const sqlSteps = (n: number): ResetStep => ({
  n, title: "Reload privileges, then set a new root password",
  sql: `FLUSH PRIVILEGES;\nALTER USER 'root'@'localhost' IDENTIFIED BY '${NEW}';\nFLUSH PRIVILEGES;\nEXIT;`,
  note: "FLUSH first — the grant tables aren't loaded in skip-grant mode until you do. If root uses socket auth, use: ALTER USER 'root'@'localhost' IDENTIFIED VIA mysql_native_password USING PASSWORD('" + NEW + "');",
});

/** Detect the local MariaDB install and return the exact reset steps for it. Read-only. */
export async function dbResetGuide(): Promise<DbResetGuide> {
  const platform = process.platform;
  const safe = (await which("mariadbd-safe")) || (await which("mysqld_safe")) || "mariadbd-safe";
  const dir = await dataDir();
  const dd = dir ? ` --datadir=${dir}` : "";
  const ddNote = `>>> The --datadir is REQUIRED — without it mariadbd-safe uses the wrong (parent) directory, the mysql system tables aren't loaded, and you get "Table 'mysql.db' doesn't exist" + "ALTER USER … cannot execute" (skip-grant).${dir ? ` Detected: ${dir}` : " Couldn't auto-detect it — find it with: mariadbd --verbose --help | grep '^datadir'"}. Wait ~5 seconds after starting.`;
  const caution = "Only do this if you've genuinely forgotten the root password. It stops MariaDB briefly and starts it with authentication OFF — run it on a machine only you can reach, and start the server back to normal as soon as you've set the new password.";

  if (platform === "darwin" && (await brewHasMaria())) {
    return {
      platform: "macOS · Homebrew", manager: "brew services", caution,
      steps: [
        { n: 1, title: "Stop MariaDB (and kill any stray instance)", cmd: "brew services stop mariadb; pkill -f mariadbd-safe; pkill mariadbd", note: "The pkills clear a half-started reset attempt so you begin clean." },
        { n: 2, title: "Start it with authentication OFF, from the REAL data dir (in the background)", cmd: `${safe} --skip-grant-tables --skip-networking${dd} &`, note: ddNote },
        { n: 3, title: "Connect as root (no password needed now)", cmd: "mysql -u root" },
        sqlSteps(4),
        { n: 5, title: "Shut the skip-grant instance down", cmd: "pkill mariadbd" },
        { n: 6, title: "Start MariaDB normally again", cmd: "brew services start mariadb" },
        { n: 7, title: "Verify — enter the NEW password when prompted", cmd: "mysql -u root -p" },
      ],
    };
  }
  if (platform === "linux") {
    return {
      platform: "Linux · systemd", manager: "systemctl", caution,
      steps: [
        { n: 1, title: "Stop MariaDB (and kill any stray instance)", cmd: "sudo systemctl stop mariadb; sudo pkill -f mariadbd-safe; sudo pkill mariadbd" },
        { n: 2, title: "Start it with authentication OFF, from the REAL data dir", cmd: `sudo ${safe} --skip-grant-tables --skip-networking${dd} &`, note: ddNote },
        { n: 3, title: "Connect as root", cmd: "sudo mysql -u root" },
        sqlSteps(4),
        { n: 5, title: "Shut the skip-grant instance down", cmd: "sudo pkill mariadbd" },
        { n: 6, title: "Start MariaDB normally again", cmd: "sudo systemctl start mariadb" },
        { n: 7, title: "Verify", cmd: "mysql -u root -p" },
      ],
    };
  }
  return {
    platform: `${platform} · generic`, manager: "manual", caution,
    steps: [
      { n: 1, title: "Stop the database server (your platform's way), then: pkill mariadbd" },
      { n: 2, title: "Start it with authentication OFF, from the REAL data dir", cmd: `${safe} --skip-grant-tables --skip-networking${dd} &`, note: ddNote },
      { n: 3, title: "Connect as root", cmd: "mysql -u root" },
      sqlSteps(4),
      { n: 5, title: "Shut the skip-grant instance down", cmd: "pkill mariadbd" },
      { n: 6, title: "Start the database normally again (your platform's way)" },
      { n: 7, title: "Verify", cmd: "mysql -u root -p" },
    ],
  };
}
