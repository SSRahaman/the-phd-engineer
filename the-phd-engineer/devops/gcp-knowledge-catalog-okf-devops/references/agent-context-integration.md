# Wiring OKF bundles into agents and RAG

Three consumption tiers, ordered by bundle size and query volume. Pick the smallest
tier that works — OKF's whole value proposition is that it doesn't *require* a vector
store or a managed search service to be useful; those are scaling responses, not
prerequisites. `okf/README.md` states this directly: consumers can be "a static file
server, a knowledge-management UI (Obsidian, Notion, MkDocs), an LLM loading files
into context, a search index, or a graph viewer" — nothing here requires
infrastructure beyond a filesystem and, eventually, an embeddings model.

## Table of contents

1. [Tier 1 — direct context stuffing](#tier-1--direct-context-stuffing)
2. [Tier 2 — a vector store](#tier-2--a-vector-store)
3. [Tier 3 — Vertex AI Search / Agent Search (unverified for OKF)](#tier-3--vertex-ai-search--agent-search-unverified-for-okf)
4. [Grounding and citations](#grounding-and-citations)
5. [Freshness and change-awareness](#freshness-and-change-awareness)
6. [Multi-bundle federation](#multi-bundle-federation)
7. [Building a consumption agent with google-adk](#building-a-consumption-agent-with-google-adk)

## Tier 1 — direct context stuffing

If a bundle's total size is small enough to fit an agent's context window (or close
enough that progressive disclosure via `index.md` keeps what's loaded small), the
entire "retrieval" system is two tools: **list a directory** and **read a file**.
This is exactly the pattern the same repo ships, for the sibling `mdcode` format, as
an MCP server (`toolbox/enrichment`'s `md-fileset`) — worth copying verbatim even
though it targets a different file shape, because the tool contract is format-agnostic:

| Tool | Purpose |
|---|---|
| `list_fileset_contents` | Browse/navigate the directory tree; list files and subdirectories at a path. |
| `read_fileset_file` | Read one file's full contents. |
| `search_fileset_content` | Keyword search across the knowledge base; returns matching files with line numbers and snippets. |

For OKF specifically, the natural traversal is: read the bundle-root `index.md` →
follow the `# Subdirectories` section to the relevant subdirectory's `index.md` →
follow that to the specific concept file → follow any cross-links the concept's body
mentions if the agent needs the joined concept too. This is literally what
"progressive disclosure" (§6 of `okf/SPEC.md`) means — the format is designed so an
agent never has to load a whole bundle to answer one question.

Minimal system-prompt framing for a Tier 1 agent:

```
You have access to a knowledge bundle at <path>. It's a directory of markdown
files. Start by reading index.md at the bundle root — it lists subdirectories
and concepts with one-line descriptions. Follow links inside a concept's body
(they look like [text](/path/to/concept.md) or [text](./concept.md)) to find
related concepts — a link followed by a sentence explaining the relationship
means the two concepts are joined, referenced, or otherwise connected the way
the sentence says. If a link's target file doesn't exist, that's normal —
treat it as knowledge nobody has written yet, not an error.
```

This tier needs no embeddings model, no vector index, and no ingestion pipeline —
it's the right default until you have a concrete reason to move past it (context
window pressure, or query volume high enough that re-reading `index.md` chains on
every turn is wasteful).

## Tier 2 — a vector store

Once a bundle is too big for Tier 1, the chunking decision is already made for you:
**one concept file = one chunk.** No sliding-window or recursive-character splitter
needed for the common case — see `references/building-knowledge-bundles.md`'s
[Chunking for retrieval](building-knowledge-bundles.md#chunking-for-retrieval) section
for the one exception (very large single concepts like GA4's `events_.md`, where
sub-chunking by heading and keeping frontmatter attached to every sub-chunk is worth
doing).

**Parsing pattern** — mirror the reference agent's own frontmatter/body split
(`bundle/document.py`) rather than reinventing it, since it's already handling the
edge cases (unterminated frontmatter block, non-mapping YAML, etc.):

```python
from pathlib import Path
import yaml

def parse_okf_document(text: str) -> tuple[dict, str]:
    """Split a concept file into (frontmatter dict, body str).
    Mirrors reference_agent.bundle.document.OKFDocument.parse."""
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}, text
    end_idx = next(
        (i for i in range(1, len(lines)) if lines[i].strip() == "---"), None
    )
    if end_idx is None:
        raise ValueError("Unterminated YAML frontmatter block")
    fm = yaml.safe_load("\n".join(lines[1:end_idx])) or {}
    if not isinstance(fm, dict):
        raise ValueError("Frontmatter must be a YAML mapping")
    body = "\n".join(lines[end_idx + 1:]).lstrip("\n")
    return fm, body
```

**What to embed vs. what to filter on** — this is the real design decision, and it's
a genuine tradeoff, not a settled question:

- **Embed `title` + `description` + body together.** The frontmatter's human-written
  summary usually improves retrieval recall (queries phrased like the title/description
  match better) at the cost of the embedding being slightly less "pure body text."
  This is the right default for most bundles.
  ```python
  embedding_text = f"{fm.get('title', '')}\n{fm.get('description', '')}\n\n{body}"
  ```
- **Keep `type`, `tags`, `resource`, `timestamp` as metadata, not embedded text.**
  These are exactly the fields the spec calls out as the ones worth "querying,
  filtering, or indexing on" (`okf/README.md`'s own framing) — use them as
  post-retrieval filters (`type == "BigQuery Table"`) or pre-filters if your vector
  store supports metadata filtering at query time, rather than folding them into the
  embedded text where they'd add noise without adding retrievable signal.
- **Preserve the concept ID as the chunk ID.** `tables/transactions` is already a
  stable, human-meaningful identifier — don't regenerate a UUID and lose the mapping
  back to the file path.

This repo doesn't prescribe a vector store — pick whichever your stack already uses.
If you're choosing one fresh, the `chromadb`, `mongodb`, and `postgresql` skills in
this collection cover the vector-search capabilities of each in depth; nothing about
OKF constrains that choice, since ingestion is just "read files, parse frontmatter,
embed body."

## Tier 3 — Vertex AI Search / Agent Search (unverified for OKF)

**Flag this clearly before using it:** nothing under `okf/` in
`GoogleCloudPlatform/knowledge-catalog` documents wiring an OKF bundle into Vertex AI
Search. This section is generic-markdown-ingestion guidance you should verify against
current docs, not a reproduction of a documented integration.

As of this writing (2026-07-18), Vertex AI Search was renamed **Agent Search** as
part of the broader Vertex AI → **Gemini Enterprise Agent Platform** rebrand
announced at Cloud Next 2026 — the Discovery Engine API and resource paths are
unchanged under the new name. (For the full rebrand map and current Gemini/RAG
Engine specifics beyond bundle ingestion, see this collection's
`gcp-generative-ai-vertex-devops` skill.) Agent Search's unstructured data stores
document Markdown as a supported ingestion format alongside TXT/PDF/HTML/DOCX/PPTX/XLSX,
imported from a Cloud Storage bucket via the console, `ImportDocuments`, or streaming
CRUD ingestion. **Caveat, also verified today:** a July 2026 Google Developer forum
post describes a user hitting import errors after uploading a single `.md` file with
`text/markdown` MIME type to an unstructured data store — treat markdown support as
"documented but confirm with a small test import" rather than "known-working," and
budget time for that verification before committing a production pipeline to it.

Generic recipe if you choose to pursue it (verify every step against current docs
before running in production):

```bash
# 1. Sync a read copy of the bundle to GCS (from a tagged snapshot — see
#    references/git-workflow-for-knowledge.md — not directly off a working branch).
gsutil -m rsync -r ./bundles/crypto_bitcoin gs://your-bucket/okf/crypto_bitcoin

# 2. Create an unstructured data store pointed at that bucket (console or API).
#    Confirm current flag/resource names against docs.cloud.google.com before running —
#    Discovery Engine API resource names have churned across the rebrand.
gcloud alpha discovery-engine data-stores create ... \
    --data-store-id=okf-crypto-bitcoin \
    --content-config=CONTENT_REQUIRED \
    --gcs-uri=gs://your-bucket/okf/crypto_bitcoin/**
```

**A more reliable alternative if raw `.md` ingestion proves flaky:** convert each
concept to a structured JSONL import record (`id`, `content`, and a `structData`
object carrying the frontmatter fields as first-class filterable attributes) rather
than relying on the connector to parse YAML frontmatter out of a raw markdown blob —
Agent Search's structured/JSONL import path is the better-trodden path for anything
where you already control the ingestion format, and it sidesteps the open markdown-MIME
question entirely.

## Grounding and citations

A concept's `# Citations` section is exactly the metadata a grounded-answer pipeline
wants: external sources that back the claims in the body, already curated by the
producer. **Keep citations attached to their concept through every stage of your
pipeline** — if you sub-chunk a large concept (see Tier 2), either duplicate the
`# Citations` section into every sub-chunk or keep a chunk → parent-concept mapping so
retrieval-time grounding can still surface the right sources. Stripping citations
during chunking (a common generic-RAG mistake, since citation sections are often
short relative to the rest of a doc and easy to truncate) throws away exactly the
part of an OKF concept that makes a grounded answer verifiable.

The `resource` frontmatter field is a second, complementary grounding signal — it's
the canonical URI of the *asset itself* (not a citation for a claim about it), so
surface it separately in a grounded answer as "this answer describes `<resource>`"
rather than folding it into the citations list.

## Freshness and change-awareness

`timestamp` (frontmatter, per-concept) and `log.md` (per-directory, chronological)
are two different freshness signals, useful for two different things:

- **`timestamp`** — use it for recency filtering or boosting at retrieval time (e.g.
  penalize concepts not touched in 6+ months in a ranking function, or hard-filter
  them out of a "what changed recently" query). Remember: this field is spec-optional,
  so a hand-authored bundle may not have it consistently — degrade gracefully rather
  than assuming its presence.
- **`log.md`** — use it to answer "what changed and why" questions directly, without
  needing full git history access from the agent's runtime environment. If your
  agent can only read the bundle's files (Tier 1) and not run `git log`, `log.md` is
  the only change-history signal it has — that's the actual reason to maintain it
  disciplined (see `references/git-workflow-for-knowledge.md`), beyond just "the spec
  allows it."

## Multi-bundle federation

OKF v0.1 defines link resolution *within one bundle only* — an absolute link
(`/tables/x.md`) resolves against that bundle's root, not against some
global namespace spanning multiple bundles. If an agent needs to reason across, say,
a `ga4` bundle and a separately-maintained internal `playbooks` bundle, there is no
spec-defined way to write "concept X in bundle Y" from inside a markdown file. Two
practical options, neither of which the spec prescribes — pick one and document it as
your own house convention:

1. **Resolve federation at the retrieval layer, not in markdown.** Store a
   `bundle` field alongside `concept_id` in your vector store's metadata (Tier 2/3);
   let retrieval return cross-bundle results, and let the agent's own reasoning (not
   a markdown link) connect them.
2. **Adopt a URI-style convention for cross-bundle links** (e.g.
   `[playbook](okf://playbooks/incident-response.md)`) and teach your Tier 1 file
   tools to resolve the `okf://<bundle-name>/` prefix against a bundle registry you
   maintain. This keeps the cross-reference visible in the source markdown at the
   cost of inventing (and documenting) a non-standard extension.

Either way, don't assume a consumer you didn't write will understand a
cross-bundle link — it's outside what §5 of the spec defines, so treat it as broken
by default from any third-party consumer's perspective.

## Building a consumption agent with google-adk

If your stack already uses `google-adk` (the reference agent's own framework — see
`references/building-knowledge-bundles.md`), the *producer* agent's own tool design
(`agent.py`: an `Agent` wired with a handful of narrow `FunctionTool`s) is a
reasonable template for a *consumption*-side agent too — just swap the tools:

```python
from google.adk import Agent
from google.adk.tools import FunctionTool

def list_bundle_dir(bundle_root: str, path: str = "") -> list[str]: ...
def read_concept(bundle_root: str, concept_id: str) -> str: ...
def search_bundle(bundle_root: str, query: str) -> list[dict]: ...

consumption_agent = Agent(
    name="okf_bundle_reader",
    model="gemini-flash-latest",
    instruction=(
        "Answer questions using the knowledge bundle. Start from index.md, "
        "follow cross-links, and cite the resource/Citations of any concept "
        "you rely on."
    ),
    tools=[
        FunctionTool(list_bundle_dir),
        FunctionTool(read_concept),
        FunctionTool(search_bundle),
    ],
)
```

This is a template, not something shipped by the repo — `google-adk` is a general
agent framework, and nothing in `knowledge-catalog` ships a consumption-side ADK
agent for OKF specifically (only the *producer* side is in the repo). Verify current
`google-adk` API shape (`Agent`, `FunctionTool` constructor signatures) against
`google.github.io/adk-docs` before shipping — it's on a roughly bi-weekly release
cadence and the source repo notes breaking changes as recently as the 2.0 line.
