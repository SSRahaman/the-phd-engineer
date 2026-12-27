/**
 * From which folders does a shell command push, and to which remote? The `PreToolUse` hook asks this
 * (lib/gitAccount.mjs) about the commands Claude is about to run.
 *
 * >>> RULE: it never guesses. A push is left out when its folder or its remote depends on something only the shell
 * knows (`$DIR`, `$(…)`, `*`, a folder that is not there yet), when an option or a variable gives Git other settings
 * (`git -c`, `GIT_DIR=`), and when an earlier part of the same command may change them (`git remote set-url`,
 * `phd git account demo-work && git push`). A question that is wrong would teach people to say yes without reading.
 *
 * It reads the shell's grammar as far as that needs: quotes, `cd`, `( … )`, `$( … )`, pipes, comments, here-documents.
 * Claude writes most commits as `git commit -m "$(cat <<'EOF' … EOF )" && git push`, so the last two are not rare.
 * What it cannot read (`case`, a function) gives no answer at all. It imports nothing but node:path.
 */
import path from "node:path";

const MOST = 10;                 // folders looked at for one command: each costs a few calls of Git
class Unreadable extends Error {}

const END = /[ \t\r\n;&|<>()]/;       // ends a word outside quotes
const OPENS = new Set(["if", "for", "while", "until"]), CLOSES = new Set(["fi", "done"]);
const PASSED = new Set(["then", "else", "elif", "do", "!", "{", "}", "time", "command", "builtin", "exec", "nohup"]);
/** Options of `git` that change neither the folder nor a setting. */
const HARMLESS = new Set(["-p", "--paginate", "-P", "--no-pager", "--no-optional-locks", "--no-replace-objects", "--no-advice", "--no-lazy-fetch", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs", "--icase-pathspecs"]);
/** Options of `git push` that take the next word. */
const TAKES_NEXT = new Set(["--push-option", "--receive-pack", "--exec", "--recurse-submodules"]);
const SETS = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;
/** Variables that give Git another repository or other settings. `GIT_TERMINAL_PROMPT=0 git push` is none of them. */
const MATTERS = /^(?:GIT_(?:DIR|WORK_TREE|COMMON_DIR|NAMESPACE|EXEC_PATH|CEILING_DIRECTORIES|CONFIG\w*)|HOME|XDG_CONFIG_HOME)$/;
const READS_CONFIG = new Set(["-l", "--list", "--get", "--get-all", "--get-regexp", "--get-urlmatch", "get", "list"]);
const CHANGES_REMOTE = new Set(["add", "set-url", "rename", "remove", "rm"]);

/**
 * @param {string} command
 * @param {{ cwd: string, home: string, isDir: (dir: string) => boolean }} where
 * @returns {{ dir: string, remote: string | null }[]}   `remote`: a name or an address, null for the usual one
 */
export function pushesIn(command, { cwd, home, isDir }) {
  const s = String(command ?? "");
  if (!/\bgit\b[^]*\bpush\b/.test(s)) return [];
  const found = new Map();
  const heredocs = [];
  let i = 0;
  let sure = true;               // false from the first part on that may change what Git does here

  /* ── words ── */

  /** Up to and with the closing `mark`, from the character after the opening one. */
  function quotedPart(word, mark) {
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === mark) { i++; return; }
      if (mark === "'") { word.text += c; continue; }
      if (c === "\\") { const next = s[++i]; if (next !== "\n") word.text += /["\\$`]/.test(next ?? "") ? next : `\\${next ?? ""}`; continue; }
      if (c === "$" || c === "`") { expansion(word); i--; continue; }
      word.text += c;
    }
    throw new Unreadable("a quote is not closed");
  }

  /** `$…` or a backtick at `i`: only the shell knows what comes of it. */
  function expansion(word) {
    if (s[i] === "`") {
      for (i++; i < s.length && s[i] !== "`"; i++) if (s[i] === "\\") i++;
      if (i >= s.length) throw new Unreadable("a backtick is not closed");
      i++; word.known = false; return;
    }
    const next = s[i + 1];
    if (next === "(") {
      word.known = false;
      if (s[i + 2] === "(") return nested("(", ")");
      i += 2; list(dirNow(), ")"); return;                      // commands run in there too, and `cd` stays inside
    }
    if (next === "{") { word.known = false; return nested("{", "}"); }
    if (/[A-Za-z0-9_@*#?$!-]/.test(next ?? "")) { word.known = false; for (i += 2; /[A-Za-z0-9_]/.test(s[i] ?? ""); i++); return; }
    word.text += "$"; i++;
  }

  function nested(open, close) {
    let depth = 0;
    for (i++; i < s.length; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; }
      else if (s[i] === open) depth++;
      else if (s[i] === close && --depth === 0) { i++; return; }
    }
    throw new Unreadable(`${open} is not closed`);
  }

  function readWord() {
    const word = { text: "", known: true, plain: true };        // plain: no quotes, so it can be `if` or `{`
    const from = i;
    while (i < s.length && !END.test(s[i])) {
      const c = s[i];
      if (c === "'" || c === '"') { word.plain = false; i++; quotedPart(word, c); }
      else if (c === "$" && (s[i + 1] === "'" || s[i + 1] === '"')) {
        // $'…' has escapes of its own: with one in it, the text is not taken
        word.plain = false; i += 2;
        if (s[i - 1] === '"') { quotedPart(word, '"'); continue; }
        for (; i < s.length && s[i] !== "'"; i++) { if (s[i] === "\\") { word.known = false; i++; } else word.text += s[i]; }
        if (i++ >= s.length) throw new Unreadable("a quote is not closed");
      }
      else if (c === "$" || c === "`") { word.plain = false; expansion(word); }
      else if (c === "\\") { word.plain = false; if (s[i + 1] !== "\n") word.text += s[i + 1] ?? ""; i += 2; }
      else {
        if (c === "*" || c === "?" || c === "[" || (c === "{" && s[i + 1] !== "}" && !(i === from && END.test(s[i + 1] ?? " ")))) word.known = false;
        if (c === "~" && i === from) { if (END.test(s[i + 1] ?? " ") || s[i + 1] === "/") word.text += home; else word.known = false; }
        else word.text += c;
        i++;
      }
    }
    return word;
  }

  /* ── commands ── */

  const stack = [];                                             // one entry for each shell or subshell that is being read
  const here = () => stack[stack.length - 1];
  const dirNow = () => here()?.dir ?? null;

  function blanks() {
    for (;;) {
      if (s[i] === " " || s[i] === "\t" || s[i] === "\r") i++;
      else if (s[i] === "\\" && s[i + 1] === "\n") i += 2;
      else if (s[i] === "#") { while (i < s.length && s[i] !== "\n") i++; }
      else return;
    }
  }

  function skipHeredocs() {
    for (const { mark, tabs } of heredocs.splice(0)) {
      for (;;) {
        if (i >= s.length) throw new Unreadable("a here-document is not closed");
        const end = s.indexOf("\n", i) < 0 ? s.length : s.indexOf("\n", i);
        const line = s.slice(i, end);
        i = Math.min(end + 1, s.length);
        if ((tabs ? line.replace(/^\t+/, "") : line) === mark) break;
      }
    }
  }

  /** `>file`, `2>&1`, `<<EOF` … at `i`. The words of the command do not include them. */
  function redirection() {
    const m = /^(?:&>>?|<<<|<<-?|<>|>>|>\||[<>]&|[<>])/.exec(s.slice(i, i + 3));
    i += m[0].length;
    if (/^[<>]$/.test(m[0]) && s[i] === "(") { i++; list(dirNow(), ")"); return; }      // <( … ): a command of its own
    blanks();
    const word = readWord();
    if (m[0] === "<<" || m[0] === "<<-") heredocs.push({ mark: word.text, tabs: m[0] === "<<-" });
  }

  /** The commands up to `until` (")", or "" for the end of the text), in a shell of their own that starts in `dir`. */
  function list(dir, until) {
    const shell = { dir, open: 0, moved: false };       // open: inside if, for, while. moved: the command before was a cd
    stack.push(shell);
    let words = [], or = false, pipeDir = shell.dir, piped = false, listDir = shell.dir;
    const run = () => { if (words.length) simple(shell, words, or); words = []; };
    const endPipe = () => { run(); if (piped) shell.dir = pipeDir; piped = false; pipeDir = shell.dir; };
    for (;;) {
      blanks();
      const c = s[i];
      if (c === undefined || c === ")") {
        if ((c ?? "") !== until) throw new Unreadable("a bracket does not match");
        i++; endPipe(); stack.pop(); return;
      }
      if (c === "\n" || c === ";") { i++; endPipe(); or = false; listDir = shell.dir; if (c === "\n") skipHeredocs(); else if (s[i] === ";") throw new Unreadable("case"); continue; }
      if (c === "&" && s[i + 1] === "&") { i += 2; endPipe(); or = false; continue; }
      if (c === "|" && s[i + 1] === "|") { i += 2; endPipe(); or = true; continue; }
      if (c === "|") { i += s[i + 1] === "&" ? 2 : 1; run(); piped = true; shell.dir = pipeDir; continue; }      // each part of a pipe is a shell of its own
      if (c === "&" && s[i + 1] !== ">") { i++; endPipe(); shell.dir = listDir; pipeDir = listDir; or = false; continue; }
      if (c === "<" || c === ">" || c === "&") { redirection(); continue; }
      if (c === "(") {
        if (words.length) throw new Unreadable("a function");
        i++; list(shell.dir, ")"); continue;
      }
      const word = readWord();
      if (/^\d+$/.test(word.text) && word.plain && /[<>]/.test(s[i] ?? "")) continue;       // the 2 of 2>&1
      if (!words.length && word.plain) {
        if (word.text === "case" || word.text === "function" || word.text === "select") throw new Unreadable(word.text);
        if (OPENS.has(word.text)) { shell.open++; if (word.text === "for") while (i < s.length && s[i] !== ";" && s[i] !== "\n") i++; continue; }
        if (CLOSES.has(word.text)) { shell.open--; continue; }
        if (PASSED.has(word.text)) continue;
      }
      words.push(word);
    }
  }

  function simple(shell, words, or) {
    const { moved } = shell;
    shell.moved = false;
    const own = words.findIndex((w) => !SETS.test(w.text)), sets = own < 0 ? words : words.slice(0, own);
    if (sets.some((w) => MATTERS.test(SETS.exec(w.text)[1]))) { if (own < 0) sure = false; return; }
    const [name, ...args] = own < 0 ? [] : unwrapped(words.slice(own));
    if (!name?.known) return;
    const program = path.posix.basename(name.text);
    if (program === "cd" || program === "pushd") {
      if (or && moved) return;                   // cd x || cd y: x is there, so the second one does not run
      shell.dir = or || shell.open ? null : changed(shell.dir, args);
      shell.moved = shell.dir !== null;
    }
    else if (program === "popd") shell.dir = null;
    else if (program === "git" || program === "git.exe") gitCommand(shell, args);
    else if (program === "export" || program === "unset") { if (args.some((a) => MATTERS.test(a.text.split("=")[0]) || (!a.known && !a.text.includes("=")))) sure = false; }
    else if (program === "eval" || args.some((a, n) => a.text === (program === "gh" ? "repo" : "git") && (program === "gh" || args[n + 1]?.text === "account"))) sure = false;
  }

  /** Without `timeout 60` and `env NAME=value` in front. An option of theirs is not read: no answer then. */
  function unwrapped(w) {
    if (!w.length || !w[0].plain) return w;
    if (w[0].text === "timeout") return /^\d+(?:\.\d+)?[smhd]?$/.test(w[1]?.text ?? "") ? w.slice(2) : [];
    if (w[0].text !== "env") return w;
    let n = 1;
    while (w[n]?.text.match(SETS)) { if (MATTERS.test(w[n].text.match(SETS)[1])) return []; n++; }
    return w.slice(n);
  }

  function changed(dir, args) {
    const to = args.filter((a) => !(a.plain && /^-[LPe@]+$|^--$/.test(a.text)));
    if (to.length > 1 || (to[0] && (!to[0].known || to[0].text === "-"))) return null;
    return folder(dir, to.length ? to[0].text : home);
  }

  /** `to` seen from `dir`; null when that is not known, or is no folder now. */
  function folder(dir, to) {
    if (dir === null && !path.isAbsolute(to)) return null;
    const at = path.resolve(dir ?? "/", to);
    return isDir(at) ? at : null;
  }

  function gitCommand(shell, args) {
    let { dir } = shell, n = 0;
    for (; n < args.length; n++) {
      const a = args[n];
      if (!a.known) return;
      if (a.text === "-C") { const to = args[++n]; if (!to?.known) return; dir = folder(dir, to.text); }
      else if (!a.text.startsWith("-")) break;
      else if (!HARMLESS.has(a.text)) return;
    }
    const verb = args[n]?.text, rest = args.slice(n + 1);
    if (verb === "remote" && CHANGES_REMOTE.has(rest[0]?.text)) sure = false;
    if (verb === "config" && !rest.some((a) => READS_CONFIG.has(a.text)) && rest.filter((a) => !a.text.startsWith("-")).length !== 1) sure = false;
    if (verb !== "push" || !sure || dir === null) return;
    const remote = remoteIn(rest);
    if (remote === undefined || found.size >= MOST) return;
    found.set(JSON.stringify([dir, remote]), { dir, remote });
  }

  /** The remote of `git push …`: null when none is named, undefined when only the shell knows. */
  function remoteIn(args) {
    let repo = null;
    for (let n = 0; n < args.length; n++) {
      const { text, known } = args[n];
      if (!known && !/^-[^-]|^--[a-z-]+=/.test(text)) return undefined;
      if (text === "--") return args[n + 1] ? (args[n + 1].known ? args[n + 1].text : undefined) : repo;
      if (!text.startsWith("-") || text === "-") return text;
      if (text === "--repo") { const r = args[++n]; if (!r?.known) return undefined; repo = r.text; }
      else if (text.startsWith("--repo=")) { if (!known) return undefined; repo = text.slice(7); }
      else if (TAKES_NEXT.has(text) || /^-[A-Za-z0-9]*o$/.test(text)) n++;
    }
    return repo;
  }

  try { list(path.resolve(cwd), ""); } catch (e) { if (e instanceof Unreadable) return []; throw e; }
  return [...found.values()];
}
