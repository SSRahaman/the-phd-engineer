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
