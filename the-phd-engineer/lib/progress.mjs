/**
 * What a person sees while a long command runs.
 *
 * >>> RULE: progress goes to stderr, and only when stderr is a terminal. A script, a pipe, a hook and
 * Claude read the result on stdout, which stays the same with or without a person watching.
 */
import { bytes, dim, ok, printable } from "./log.mjs";

export const plural = (n, one, many = one + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** `["500 of 812 documents"]` for a sentence about what a report has no room for, and an empty list when all of them are in it. */
export const partOf = (some, all, one, many) => (some < all ? [`${some.toLocaleString("en-US")} of ${plural(all, one, many)}`] : []);

/** One line that is drawn over itself. `keep` leaves a finished line behind and starts a new one. */
export function liveLine(out = process.stderr) {
  const live = !!out.isTTY;
  return {
    live,
    show(text) {
      if (!live) return;
      // >>> WHY cut to the width: a line that wraps is two lines, and "\r" goes back over the last one only
      out.write(`\r\x1b[K${[...text].slice(0, (out.columns || 80) - 1).join("")}`);
    },
    clear() { if (live) out.write("\r\x1b[K"); },
    keep(text) { if (live) out.write(`\r\x1b[K${text}\n`); },
  };
}

/** "about 6 min left", once enough is done to say so. */
export function timeLeft(done, of, elapsedMs) {
  if (done < 5 || elapsedMs < 5_000 || done >= of) return "";
  const s = Math.round((elapsedMs / done) * (of - done) / 1000);
  return s < 60 ? "less than a minute left" : `about ${Math.round(s / 60)} min left`;
}

const DRAW_GAP_MS = 80;      // faster than this nobody reads, and a slow remote terminal falls behind

/** Files of a skill on their way, up or down (`onProgress` of lib/skillsSync.mjs and lib/skillsPush.mjs): one line. */
export function skillProgress(out = process.stderr, now = Date.now) {
  const line = liveLine(out);
  let step = null, since = 0, drawnAt = -DRAW_GAP_MS;
  return {
    show(e) {
      if (e.step !== step) { step = e.step; since = now(); drawnAt = -DRAW_GAP_MS; }
      const who = e.name ? `${printable(e.name)}  ` : "";
      if (step === "compare") return line.show(`  ${who}comparing this computer with the library…`);
      const done = e.done ?? e.sent;
      if (done < e.of && now() - drawnAt < DRAW_GAP_MS) return;
      drawnAt = now();
      const left = timeLeft(e.bytes, e.ofBytes, now() - since);
      line.show(`  ${who}${step === "send" ? "sending" : "downloading"} ${Math.min(done + 1, e.of)} of ${plural(e.of, "file")}  ${bytes(e.bytes)} of ${bytes(e.ofBytes)}${left ? `  ${left}` : ""}`);
    },
    clear() { line.clear(); step = null; },
  };
}

/** The stages of a documentation sync (`onProgress` of lib/documentation.mjs), in plain words. */
export function syncProgress(out = process.stderr, now = Date.now) {
  const line = liveLine(out);
  let text = "", since = now(), waiting = false, last = null, drawnAt = -DRAW_GAP_MS;
  // A slow answer must not look like a stopped program: the seconds go on counting.
  const draw = () => { const s = Math.round((now() - since) / 1000); line.show(`  ${text}${waiting && s >= 3 ? `  ${s} s` : ""}`); };
  const tick = line.live ? setInterval(draw, 1000) : null;
  tick?.unref();
  const show = (t, wait = false) => {
    if (wait) since = now();
    text = t; waiting = wait;
    if (!wait && now() - drawnAt < DRAW_GAP_MS) return;       // the next second draws what was skipped
    drawnAt = now(); draw();
  };
  const done = (t) => line.keep(`  ${ok("✓")} ${t}`);
  const steps = {
    ask: () => show("Asking the dashboard what it has…", true),
    read: ({ files }) => show(`Reading phd documentation on this computer…  ${plural(files, "file")}`),
    plan({ files, others, same, send, sendBytes, take, remove }) {
      done(`Read ${plural(files, "file")} on this computer${others ? dim(`  (${plural(others, "file")} left out)`) : ""}`);
      const todo = [send && `${plural(send, "file")} to send (${bytes(sendBytes)})`, take && `${plural(take, "change")} to download`, remove && `${plural(remove, "page")} to remove from the dashboard`].filter(Boolean);
      done(`Compared: ${[`${plural(same, "file")} already the same`, ...todo].join(", ")}`);
      since = now();
    },
    move(e) {
      last = e;
      const size = e.ofBytes ? `  ${bytes(e.bytes)} of ${bytes(e.ofBytes)}` : "";
      const left = timeLeft(e.done, e.of, now() - since);
      show(`Syncing ${e.done.toLocaleString("en-US")} of ${e.of.toLocaleString("en-US")}  ${Math.floor((e.done / e.of) * 100)}%${size}${left ? `  ${left}` : ""}  ${printable(e.path)}`);
      if (e.done === e.of) done(`Went through ${plural(e.of, "change")}`);
    },
    retry: ({ seconds }) => show(`The dashboard did not answer. Trying again in ${seconds} s${last ? `  (${last.done} of ${last.of} done)` : ""}`),
    check: () => show("Checking both copies and the project context…", true),
  };
  return {
    onProgress: (e) => steps[e.step](e),
    /** How far it got, for the sentence a person reads after Ctrl+C. */
    reached: () => last,
    end() { clearInterval(tick); line.clear(); },
  };
}
