# Git workflow for knowledge curation — PRs, review, CODEOWNERS, CI

**Scope check first:** none of what follows is documented or shipped by
`GoogleCloudPlatform/knowledge-catalog` itself — verified 2026-07-18, the repo has no
`.github/` directory (GitHub contents API returns 404) and no `CODEOWNERS` file at
any level. The repo's own three sample bundles are just committed as plain files with
no enforced review process visible from the outside. Everything below is this skill's
synthesized recommended practice for treating an OKF bundle as versioned
infrastructure — grounded in how the format is designed to be consumed (§1 of
`okf/SPEC.md`: "diffable in version control" is a named design goal), not a
reproduction of something upstream already does. Adopt what fits; it's guidance, not
spec.

## Table of contents

1. [Repo layout](#repo-layout)
2. [PR review checklist for a knowledge change](#pr-review-checklist-for-a-knowledge-change)
3. [CODEOWNERS by subdirectory](#codeowners-by-subdirectory)
4. [Merge conflicts in frontmatter](#merge-conflicts-in-frontmatter)
5. [CI: conformance linting](#ci-conformance-linting)
6. [log.md discipline](#logmd-discipline)
7. [Deprecating vs. deleting a concept](#deprecating-vs-deleting-a-concept)
8. [Tagging and distributing a bundle snapshot](#tagging-and-distributing-a-bundle-snapshot)

## Repo layout

Two viable patterns, both spec-legal (§3: "a bundle MAY be distributed as … a
subdirectory within a larger repository"):

**Bundle-per-repo.** The bundle root *is* the repo root. Simplest mental model,
cleanest `git log` per bundle, easiest to hand off bundle ownership to a different
team by transferring the whole repo. This is what you get if you literally
`git init` inside `./bundles/crypto_bitcoin/`.

**Bundle-as-subdirectory of a monorepo.** Mirrors how `GoogleCloudPlatform/knowledge-catalog`
itself is laid out — `okf/bundles/<name>/` sits inside a repo that also has the
producer tooling. Use this when multiple bundles share reviewers/CI config, or when
the bundle's lifecycle is tightly coupled to the code that produces it (e.g. you're
committing the `enrich` recipe alongside its output bundle, matching the repo's own
`samples/<name>/` recipe ↔ `bundles/<name>/` output pairing).

Either way, keep the **recipe separate from the bundle** if you're using the
reference agent — a `samples/<name>/README.md` (or equivalent) documenting the exact
seed URLs and `enrich` invocation lets a reviewer or future maintainer *reproduce*
the bundle, not just read it. This is directly copied from the source repo's own
convention (`okf/samples/<name>/README.md` next to `okf/bundles/<name>/`).

## PR review checklist for a knowledge change

A knowledge PR reviews differently from a code PR — you're not asking "does it
compile," you're asking "is this still true." A practical checklist:

- **Does `type` exist and is it non-empty on every new/changed concept?** This is the
  one thing that actually breaks conformance (§9) if missing — flag it as a blocking
  comment, not a nit.
- **If `resource` is set, does the URI still resolve** to the asset it claims to
  describe? A stale BigQuery console URL after a table rename is the single most
  common rot mode for OKF bundles pointing at live infrastructure.
- **Was `timestamp` bumped** on every concept whose body actually changed? Stale
  timestamps make freshness-based retrieval ranking (see
  `references/agent-context-integration.md`) lie to the agent.
- **Is a new cross-link intentional and, where it should be, reciprocal?** If concept
  A's body says "joined with B", check whether B's body should say so too — the spec
  doesn't require reciprocity, but one-directional FK descriptions are an easy way to
  leave a searcher stuck at a dead end depending which concept they land on first.
- **Does the `# Schema` format match the rest of the bundle?** (table vs. flat bullets
  vs. nested bullets — see `references/okf-format-spec.md`). Mixing styles within one
  bundle isn't non-conformant, but it degrades the "learn the pattern once" value of
  consistency for both human reviewers and an agent doing few-shot pattern matching
  across concepts.
- **Did a directory gain/lose a concept without its `index.md` being regenerated?**
  Either regenerate mechanically (mirror `bundle/index.py`'s grouping-by-`type`
  convention — see `references/okf-format-spec.md`) or, if hand-maintained, check the
  diff by hand.
- **Was the change logged?** See [log.md discipline](#logmd-discipline) below.

## CODEOWNERS by subdirectory

Standard GitHub `CODEOWNERS` syntax works unmodified against a bundle's directory
layout, because OKF's directory structure already partitions knowledge by domain.
Example, mirroring the crypto_bitcoin/GA4/Stack Overflow style layout:

```
# CODEOWNERS — repo root

# Default: data engineering owns dataset/table-level facts.
/datasets/          @your-org/data-eng
/tables/            @your-org/data-eng

# Derived reference material (joins, metrics, playbooks) usually belongs
# to whoever consumes it, not whoever produces the raw tables.
/references/metrics/   @your-org/analytics
/references/joins/     @your-org/analytics
/playbooks/             @your-org/sre

# Anyone touching a bundle root index.md or log.md needs a second pair
# of eyes regardless of subdirectory, since it's structural.
/index.md           @your-org/data-eng @your-org/analytics
/log.md              @your-org/data-eng @your-org/analytics
```

This scales cleanly with bundle size because ownership boundaries and directory
boundaries are the same axis by construction — you're not maintaining a separate
ownership map, you're just pointing `CODEOWNERS` at the tree that already exists.

## Merge conflicts in frontmatter

YAML frontmatter merges like code, with one sharp edge: **list-valued fields**
(`tags`) conflict more often than scalar fields, because two branches independently
appending different tags produces a real 3-way merge conflict, not a clean union —
git has no semantic understanding that a YAML list merge should usually be a set
union. Two mitigations:

- Keep `tags` short and stable; treat adding a tag as worth its own small PR rather
  than bundling it into an unrelated content change, so conflicts are rare and
  trivial to resolve by hand when they happen.
- If tag churn is frequent enough to matter, consider a `.gitattributes` merge driver
  for the specific files, or just accept manual resolution — this is a case where
  "accept both, dedupe" is almost always the right resolution, so it's low-risk to
  resolve quickly rather than needing deep review.

Body-text conflicts behave exactly like prose merge conflicts in any markdown doc —
nothing OKF-specific there.

## CI: conformance linting

Since upstream ships no CI for this, wire your own. This skill includes a working
validator at `scripts/validate_okf_bundle.py` (repo root of this skill) that
implements OKF §9's three hard conformance rules as **errors** (non-zero exit) and
the softer recommendations as **warnings** (zero exit, printed to stderr):

```bash
python3 scripts/validate_okf_bundle.py ./bundles/crypto_bitcoin
```

Exit codes: `0` = conformant (warnings allowed), `1` = at least one hard conformance
violation, `2` = usage error (bad path, etc). By default it does **not** fail on
broken internal links — per §9 that's explicitly not grounds to reject a bundle — but
you can opt into treating broken links as build-breaking with `--strict-links` if
your organization wants a stricter local policy than the spec requires (make that a
deliberate choice, not an accident — document why in the CI config comment if you
turn it on).

A minimal GitHub Actions wiring, gating any PR that touches the bundle path:

```yaml
# .github/workflows/okf-lint.yml
name: OKF bundle conformance

on:
  pull_request:
    paths:
      - 'bundles/**/*.md'

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: pip install pyyaml
      - run: python3 scripts/validate_okf_bundle.py ./bundles/crypto_bitcoin
```

If you also run the reference agent's own `pytest` suite as a dependency check
(`okf/pyproject.toml` wires `[tool.pytest.ini_options] testpaths = ["tests"]`,
`pythonpath = ["src"]`), that's validating the *producer tooling*, not your bundle
content — keep the two CI jobs conceptually separate: one lints the agent code (if
you've forked/extended it), the other lints the knowledge artifacts it produces.

## log.md discipline

`log.md` is optional per spec, but if you adopt it, the value comes entirely from
discipline: **update it in the same PR** that changes the concepts it describes, not
as a separate housekeeping pass later (which reliably gets skipped). Minimal
convention:

```markdown
# Directory Update Log

## 2026-07-18
* **Update**: Refreshed [transactions](tables/transactions.md) schema after the
  upstream bitcoin-etl pipeline added a `virtual_size` field (PR #142).
* **Deprecation**: Removed the `total_input_value` derived metric — superseded by
  [inputs.value aggregation](references/metrics/total_input_value.md) (PR #145).
```

Referencing the PR number in the log entry gives a reader a path from "what changed
and why" straight to the full diff and its review discussion — the log itself should
stay terse; let git carry the detail. Date headings must be ISO 8601 `YYYY-MM-DD`
per spec §7 — don't let a CI step silently accept `07/18/2026` or similar.

## Deprecating vs. deleting a concept

Nothing stops you from just deleting a concept file — the spec requires consumers to
tolerate the resulting broken links (§5.3, §9), so it's not a conformance violation.
But it's a worse experience for anyone who follows an old link expecting *something*.
Prefer, in order:

1. **Mark it deprecated in its own frontmatter and body** (e.g. add a `deprecated: true`
   extension key — legal per §4.1's "producers MAY include any additional keys" — and
   a body note pointing at the replacement), keep the file, let it age out of active
   linking naturally.
2. **If you do delete it, log the deletion** in `log.md` with a `**Deprecation**` or
   `**Removal**` entry and, ideally, a pointer to what replaced it, so an agent (or
   human) that hits the dead link via an old cross-link can at least find the log and
   learn where the knowledge moved.
3. **Avoid deleting a concept that's a common cross-link target** (a dataset-level or
   table-level concept many other concepts point at) without a grace period — the
   blast radius of one broken link is every concept that linked to it.

## Tagging and distributing a bundle snapshot

Because a bundle is "just a directory" (§3), standard git tooling for point-in-time
distribution works unmodified:

```bash
# Tag a bundle release
git -C ./bundles/crypto_bitcoin tag -a v2026.07.18 -m "Post bitcoin-etl schema update"

# Ship a tarball snapshot to a consumer that only wants files, not live git access
git -C ./bundles/crypto_bitcoin archive --format=tar.gz -o crypto_bitcoin-v2026.07.18.tar.gz v2026.07.18
```

This matters for consumers that ingest a bundle into a separate system on a schedule
(e.g. a nightly sync into a vector store — see `references/agent-context-integration.md`)
rather than reading live from git: pin the sync to a tag, not `main`, so a bad PR
merged mid-day doesn't immediately propagate into production retrieval before review
artifacts (CI, the `viz.html` diff-review trick below) have had a chance to catch it.

**Reviewing a bundle PR visually before merge:** regenerate `viz.html`
(`reference-agent visualize --bundle .`) on the PR branch and open it locally, or wire
a CI step that uploads it as a build artifact — it's a genuinely fast way to spot an
accidentally-orphaned concept (no inbound edges) or an unintended new cross-bundle
hub, which is much harder to see from a text diff of 5 changed files.
