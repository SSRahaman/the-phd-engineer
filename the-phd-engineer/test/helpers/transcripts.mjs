/** Build Claude Code transcript files the way Claude Code lays them out. */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { encodeCwd } from "../../lib/sessions.mjs";

export const SESSION_A = "0a1b2c3d-1111-4222-8333-444455556666";
export const SESSION_B = "0a1b2c3d-aaaa-4bbb-8ccc-ddddeeeeffff";

/** One transcript line (a JSON object + "\n"), shaped like the real thing. */
export function line(i, { cwd = "/work/shop", sessionId = SESSION_A, role = i % 2 ? "assistant" : "user", text = `message number ${i} — with a multi-byte tail: héllo ✓ 日本語`, gitBranch = "main" } = {}) {
  const base = { parentUuid: null, isSidechain: false, cwd, sessionId, version: "2.1.0", gitBranch, type: role, uuid: `uuid-${i}`, timestamp: new Date(1750000000000 + i * 1000).toISOString() };
  const message = role === "assistant"
    ? { role: "assistant", model: "claude-test-model-1", content: [{ type: "text", text }] }
    : { role: "user", content: text };
  return JSON.stringify({ ...base, message }) + "\n";
}

/** Where Claude Code keeps the transcript of `sessionId` run in `cwd`. */
export function transcriptPath(claudeDir, cwd, sessionId = SESSION_A) {
  return path.join(claudeDir, "projects", encodeCwd(cwd), `${sessionId}.jsonl`);
}

/** Write `count` lines; returns `{ file, text }`. */
export function writeTranscript(claudeDir, { cwd = "/work/shop", sessionId = SESSION_A, count = 6, from = 0, ...rest } = {}) {
  const file = transcriptPath(claudeDir, cwd, sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  let text = "";
  for (let i = from; i < from + count; i++) text += line(i, { cwd, sessionId, ...rest });
  writeFileSync(file, text);
  return { file, text };
}

export function appendLines(file, { count = 2, from = 100, ...rest } = {}) {
  let text = "";
  for (let i = from; i < from + count; i++) text += line(i, rest);
  appendFileSync(file, text);
  return text;
}
