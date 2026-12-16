import { fail, guard, json } from "@/lib/api";
import { answer, readParams } from "@/lib/search/answer";
import { searchCorpus } from "@/lib/search/corpus";

export const dynamic = "force-dynamic";

/**
 * GET /api/search?q=&kinds=&project=&limit=&cursor= — one search across the workspace.
 * The contract is docs/designs/search.md, section 4; the rules are in lib/search.
 *
 * >>> RULE: read permission, checked before anything is read. Search shows a caller nothing the
 * lists it draws on would not (each of them asks for the same permission).
 * >>> RULE: the parameters are checked before the store is touched, so a malformed request costs
 * no reads.
 */
export async function GET(req: Request) {
  const refused = await guard(req, "read");
  if (refused) return refused;
  const read = readParams((name) => new URL(req.url).searchParams.get(name));
  if (!read.ok) return fail(read.message, 400);
  const corpus = await searchCorpus({ only: read.params.kinds });
  return json(answer(corpus, read.params));
}
