/*
  A picture of Terminal. The words come from a file in `terminal/`, and they are what the command really printed in a test run with made-up names.

  A line that starts with "$ " is what the person types. "[3] " before it gives the line that number.
  The window is 80 letters wide, as Terminal opens it. A longer line goes on below, between two words where it can.
*/
import { readFileSync } from "node:fs";
import path from "node:path";

const escape = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function terminalPage(name, folder) {
  const lines = readFileSync(path.join(import.meta.dirname, "terminal", `${name}.txt`), "utf8").replace(/\n+$/, "").split("\n");
  const rows = lines.map((line) => {
    const [, number, rest] = /^(?:\[(\d+)\] )?(.*)$/.exec(line);
    const typed = rest.startsWith("$ ");
    return `<div class="line${typed ? " typed" : ""}">${number ? `<b class="number">${number}</b>` : ""}${typed ? `<span class="prompt">alex@home-mac ${escape(folder)} %</span> ${escape(rest.slice(2))}` : escape(rest) || "&nbsp;"}</div>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    :root{--bg:#fff;--bar:#ececec;--line:#d3d2cd;--ink:#1b1b19;--muted:#6f6e68}
    [data-theme=dark]{--bg:#18181a;--bar:#26262a;--line:#3b3b41;--ink:#ededeb;--muted:#909095}
    body{margin:0;padding:12px;background:var(--bg);display:inline-block}
    .window{border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--bg);color:var(--ink)}
    .bar{display:flex;align-items:center;gap:8px;padding:9px 12px;background:var(--bar);font:600 12px/16px system-ui,sans-serif;color:var(--muted)}
    .bar i{width:12px;height:12px;border-radius:50%}.bar span{flex:1;text-align:center;margin-right:60px}
    .text{padding:12px 16px 16px 34px;font:13px/20px ui-monospace,SFMono-Regular,Menlo,monospace;width:80ch;white-space:pre-wrap;overflow-wrap:anywhere}
    .line{position:relative}.typed{font-weight:600}.prompt{font-weight:400;color:var(--muted)}
    .number{position:absolute;left:-28px;top:-1px;width:22px;height:22px;border-radius:50%;background:#d6336c;color:#fff;text-align:center;font:700 13px/22px system-ui,sans-serif}
  </style></head><body><div class="window"><div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>Terminal</span></div><div class="text">${rows.join("")}</div></div></body></html>`;
}
