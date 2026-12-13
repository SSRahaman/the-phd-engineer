import { readClaudeFile, parseTranscript, globalClaudeRoot, projectClaudeRoot } from "@/lib/claudeScan";
import { getStore } from "@/lib/store";
import { json, fail } from "@/lib/api";

/**
 * Read ONE file from a `.claude` workspace (path-guarded to that root). `?rel=` is the
 * relative path from a scan. A `.jsonl` session is parsed into readable turns; anything
 * else (memory/skill markdown) is returned as raw text.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const rel = url.searchParams.get("rel");
  if (!rel) return fail("rel is required");

  let root = globalClaudeRoot();
  if (url.searchParams.get("scope") === "project") {
    const id = url.searchParams.get("id");
    const p = id ? await (await getStore()).getProject(id) : null;
    if (!p?.rootPath) return fail("project not found or has no folder", 404);
    root = projectClaudeRoot(p.rootPath);
  }

  const file = await readClaudeFile(root, rel);
  if (!file) return fail("not found, or outside the workspace", 404);
  if (rel.endsWith(".jsonl")) return json({ rel: file.rel, truncated: file.truncated, turns: parseTranscript(file.content) });
  return json(file);
}
