import { scanClaude, globalClaudeRoot, projectClaudeRoot } from "@/lib/claudeScan";
import { getStore } from "@/lib/store";
import { json, fail } from "@/lib/api";

/**
 * Read-only scan of a `.claude` workspace. `?scope=global` (the machine's ~/.claude) or
 * `?scope=project&id=<projId>` (that project's own `<rootPath>/.claude`). Returns
 * `{ root, exists, sessions, memory, skills }`. GET is open (local, owner's machine).
 *
 * Each session carries the person's own MARKS — the `name` they gave it and whether it is
 * `starred`. Those are stored HERE, not in `.claude`: the scanner never writes (see its
 * RESTRICTION), so they are merged on the way out. An unmarked session has `name: null,
 * starred: false` and simply shows its uuid.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const store = await getStore();

  let scan;
  if (url.searchParams.get("scope") === "project") {
    const id = url.searchParams.get("id");
    if (!id) return fail("project id required");
    const p = await store.getProject(id);
    if (!p) return fail("project not found", 404);
    if (!p.rootPath) return fail("this project has no folder set");
    scan = await scanClaude(projectClaudeRoot(p.rootPath));
  } else {
    scan = await scanClaude(globalClaudeRoot());
  }

  const marks = new Map((await store.listClaudeSessionMarks().catch(() => [])).map((m) => [m.sessionId, m]));
  return json({
    ...scan,
    sessions: scan.sessions.map((s) => {
      const m = marks.get(s.id);
      return { ...s, name: m?.name ?? null, starred: !!m?.starred };
    }),
  });
}
