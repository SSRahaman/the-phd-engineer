// Private agent installs use a dashboard download or a local checkout. Keep the copy buttons and the in-app guide in sync.
const localInstall = 'npm install --global --prefix "$HOME/.local" --ignore-scripts';
const verify = 'export PATH="$HOME/.local/bin:$PATH" && phd --version';
export const desktopInstall = `${localInstall} "$HOME/Desktop/the-phd-engineer/the-phd-engineer" && ${verify}`;
export const repositoryInstall = `${localInstall} "./the-phd-engineer" && ${verify}`;

// Limit shell text to known-safe origins and the ticket alphabet. Plain HTTP
// only works on the loopback interface of a local dashboard.
export function terminalInstall(base: string, ticket: string): string | null {
  if (!/^(?:https:\/\/[a-zA-Z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]))(?::\d{1,5})?$/.test(base) ||
      !/^[\w.-]+$/.test(ticket)) return null;
  return [
    '(d=$(mktemp -d)',
    "trap 'rm -f \"$d/phd.tgz\"; rmdir \"$d\"' EXIT",
    "curl -qfsS -H 'X-PhD-Download: " + ticket + "' '" + base + "/api/auth/agent-download' -o \"$d/phd.tgz\"",
    localInstall + ' --no-audit --no-fund "$d/phd.tgz")',
    verify,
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
