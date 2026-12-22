// Private agent installs use a dashboard download or a local checkout. Keep the copy buttons and the in-app guide in sync.
const localInstall = 'npm install --global --prefix "$HOME/.local" --ignore-scripts';
// >>> WHY the last step: npm replaces the `phd` command only, and Claude Code's hooks run from the
// skill copy in ~/.claude. `--update` refreshes that copy where setup made one and adds nothing
// anywhere else, so one command serves a first install and an update.
const finish = 'export PATH="$HOME/.local/bin:$PATH" && phd --version && phd setup --update';
export const desktopInstall = `${localInstall} "$HOME/Desktop/the-phd-engineer/the-phd-engineer" && ${finish}`;
export const repositoryInstall = `${localInstall} "./the-phd-engineer" && ${finish}`;
/** The export above lasts for one window. This keeps it for every new one: zsh is the shell of a Mac. */
export const keepOnPath = `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`;

// Limit shell text to known-safe origins and the ticket alphabet. Plain HTTP
// only works on the loopback interface of a local dashboard.
function download(base: string, ticket: string): string[] | null {
  if (!/^(?:https:\/\/[a-zA-Z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::\d{1,5})?$/.test(base) ||
      !/^[\w.-]+$/.test(ticket)) return null;
  return [
    '(d=$(mktemp -d)',
    "trap 'rm -f \"$d/phd.tgz\"; rmdir \"$d\"' EXIT",
    "curl -qfsS -H 'X-PhD-Download: " + ticket + "' '" + base + "/api/auth/agent-download' -o \"$d/phd.tgz\"",
  ];
}

export function terminalInstall(base: string, ticket: string): string | null {
  const get = download(base, ticket);
  return get && [...get, localInstall + ' --no-audit --no-fund "$d/phd.tgz")', finish].join(" && ");
}

/**
 * The skill alone, for a computer that should know the method and send nothing. Needs curl and tar.
 * >>> `-m` gives the files today's date: setup skips a file whose size and date are unchanged, and
 * every npm archive carries the same fixed date. A linked folder belongs to the person, so it is refused.
 *
 * >>> RESTRICTION: the plugin files stay out. Claude Code loads a skills folder that holds
 * `.claude-plugin` as a plugin, with its hooks and MCP server. Those send prompts and sessions when
 * the computer is signed in, which is what this command promises not to do. `setup --update` reads
 * their absence as "skill only" and leaves them out too (the-phd-engineer/lib/install.mjs).
 */
const PLUGIN_FILES = [".claude-plugin", ".mcp.json", "hooks"];
export function skillInstall(base: string, ticket: string): string | null {
  const get = download(base, ticket);
  return get && [
    ...get,
    's="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/the-phd-engineer"',
    '{ [ ! -L "$s" ] || { echo "$s is a link. Update the folder it leads to." >&2; false; }; }',
    'mkdir -p "$s"',
    `tar -xzmf "$d/phd.tgz" -C "$s" --strip-components=1 ${PLUGIN_FILES.map((f) => `--exclude 'package/${f}'`).join(" ")}`,
    'echo "Skill installed in $s. Restart Claude Code.")',
  ].join(" && ");
}

/** Offer stable upgrades only. Missing or unfamiliar versions are not evidence of an older install. */
export function agentUpdateAvailable(installed: string | null, available: string | null): boolean {
  if (!installed || !available || ![installed, available].every(v => /^\d+\.\d+\.\d+$/.test(v))) return false;
  const current = installed.split(".").map(Number);
  const next = available.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (next[i] !== current[i]) return next[i] > current[i];
  }
  return false;
}
