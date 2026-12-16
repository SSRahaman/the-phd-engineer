/**
 * Read what Claude Code wrote on stdin.
 *
 * >>> WHY its own file: bin/cli.mjs needs it for the PostToolUse check that runs after every tool
 * call, before lib/hooks.mjs is loaded (see lib/liveTick.mjs). It imports nothing.
 */

/** Read all of stdin, but never wait on a terminal or a pipe nobody closes. */
export function readStdin(maxMs = 1000) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let data = "";
    const finish = () => { clearTimeout(timer); resolve(data); };
    const timer = setTimeout(finish, maxMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => { data += d; });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}
