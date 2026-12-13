# Magic Modules — how the generator works, reading a resource, contributing

## Contents
- What Magic Modules is and what it generates
- Accuracy note: the brief's "Starlark" claim, checked and not confirmed
- Engine history: Ruby+ERB → Go+`text/template`
- Anatomy of a resource definition
- Handwritten resources — when and where
- The `modular-magician` bot's generation flow
- Reading a resource to answer "does this field exist yet?"
- Contributing a fix
- Why this matters for policy preflight, not just the providers

## What it is

[Magic Modules](https://github.com/GoogleCloudPlatform/magic-modules) is the
**single source of truth** for the `google` and `google-beta` (informally TPG
and TPGB — Terraform Provider Google / Terraform Provider Google Beta)
Terraform providers. Instead of hand-writing near-identical CRUD code in two
provider repos, contributors define a GCP-API-to-Terraform-schema mapping
**once**, in this repo, and a bot generates both downstream providers (plus a
handful of other consumers) from it. The confirmed downstream repos it
generates into are:

- `terraform-provider-google`
- `terraform-provider-google-beta`
- `terraform-google-conversion` — the CAI-conversion library behind
  `gcloud beta terraform vet` (see `references/terraform-providers-and-modules.md`)
- Ansible (a Google Cloud collection)
- InSpec

This is *why* `gcloud beta terraform vet` gets near-zero-day coverage for new
resources: `terraform-google-conversion` is generated from the identical
source as the providers, on the same generation run.

## Accuracy note on "Starlark"

Some source material describes Magic Modules' contributor-facing config
language as "Go Template / Starlark." During verification of this skill,
**no evidence of Starlark usage anywhere in the Magic Modules toolchain** was
found — not in the official docs site, not in repository search, not in any
migration guide. What's actually confirmed, repeatedly, across the official
docs and the "Ruby to Go Migration" guide:

- Resource **definitions** are **YAML**.
- Custom/handwritten **code** is **Go**, using Go's `text/template` package
  for template-guarded sections (e.g. excluding a beta-only field from the GA
  provider build).
- The generator **engine** itself was rewritten from **Ruby** (using ERB
  templates) to **Go** (using `.tmpl` files), a migration documented as
  substantially complete by around December 2024.

Treat "Starlark" as unconfirmed and likely a mix-up with Bazel/Buck2's
Starlark language (a similarly-named but unrelated Python-like config
language) rather than anything in this codebase. If you find an actual
Starlark file in `magic-modules` in the future, that would postdate this
verification — check the repo directly rather than trusting this note
indefinitely.

## Engine history: Ruby+ERB → Go+`text/template`

The generator (internally "MMv1") was originally a Ruby program rendering
`.erb` (Embedded Ruby) templates. The Go rewrite changed the surface contributors
touch in a few concrete ways documented in the official "Ruby to Go Migration"
guide:

- Ruby-tagged YAML lines like `!ruby/object:Api::Type::String` became plain
  `type: String`.
- `.erb` template files were converted to Go's `.tmpl` format.
- Generation commands changed from `bundle exec ...` (Ruby/Bundler) to
  `go run ...`.
- Most of the compiler's structure was preserved file-for-file, just
  reimplemented — so a contributor familiar with the old Ruby layout can
  still navigate the Go one.

Handwritten resources kept their unit tests only partially ported during the
rewrite — the official docs note test coverage there is an acknowledged gap,
not a completed migration in every corner.

## Anatomy of a resource definition

Resources live under `mmv1/products/<Product>/`:

```
mmv1/products/Storage/
  product.yaml          # product-level metadata: base_url, API name, etc.
  Bucket.yaml            # one resource: fields, CRUD verbs, examples
```

A resource YAML maps GCP API request/response fields to Terraform schema
attributes and drives more than just the provider code — it also generates
the resource's acceptance tests and its registry documentation page from the
same `examples:` block. Fields worth knowing how to read when you're trying
to answer "does Terraform support X yet":

- `min_version` — gates a field to `beta` (i.e., `google-beta`-only) until
  it's promoted.
- `update_url` / `update_verb` — whether a field is even updatable in place
  or forces replacement.
- `immutable: true` — the field forces resource recreation on change.
- `default_value` — what Terraform assumes if you don't set it, which can
  differ from the GCP API's own default.

If you're staring at a `terraform plan` that wants to destroy/recreate a
resource over a field you didn't expect, the resource's YAML — not the
provider's Go — is usually the fastest way to find out whether that's
`immutable: true` by design.

## Handwritten resources — when and where

Not every resource is generated end-to-end from YAML. A resource or
data source is accepted as **handwritten** only when implementing it in the
generator would require overriding two or more CRUD methods — i.e., when the
generic mapping genuinely can't express the resource's behavior. Handwritten
implementation lives as Go under:

```
mmv1/third_party/terraform/services/<service>/
```

and still participates in the beta/GA split via Go-template "version guards"
in that handwritten code, rather than the YAML `min_version` field generated
resources use.

## The `modular-magician` bot's generation flow

1. A contributor opens a PR against `magic-modules` (editing YAML, or Go for
   handwritten resources).
2. The **`modular-magician`** bot generates the full downstream output —
   `terraform-provider-google`, `terraform-provider-google-beta`,
   `terraform-google-conversion`, Ansible, InSpec — to **temporary branches**
   in each downstream repo, so a reviewer can see the literal generated diff,
   not just the YAML diff.
3. Presubmit tests run against that generated output across the downstream
   repos.
4. On merge to `magic-modules` main, the bot regenerates and pushes to each
   downstream repo's **main** branch — this is the commit that eventually
   ships in a provider release.

Practical implication: **don't send a PR directly to
`terraform-provider-google`** for anything generated — it'll be overwritten
by the next generation run. Fixes to generated behavior go to `magic-modules`;
only genuinely handwritten files, or true provider-repo-only concerns (release
tooling, CI config for that repo specifically), belong in the downstream repo.

## Contributing a fix

The practical loop:

1. Clone `magic-modules`, edit the relevant `mmv1/products/<Product>/<Resource>.yaml`
   (or the handwritten Go under `mmv1/third_party/terraform/services/<service>/`
   if the fix needs CRUD logic YAML can't express).
2. Regenerate locally using the generator's `make`-based workflow (the docs
   site's *make commands* reference page documents the current targets —
   check it directly rather than assuming a target name, since these have
   changed across the Ruby→Go migration) and inspect the diff in the
   generated provider output.
3. Run the resource's acceptance tests against a real GCP project
   (`TF_ACC=1`) — generated acceptance tests come from the same `examples:`
   block in the resource YAML, so a well-written example doubles as test
   coverage.
4. Open the PR against `magic-modules`, not the downstream provider repos.

File provider **bugs** (a resource behaves wrong today) on whichever repo you
hit it in — `terraform-provider-google(-beta)` issues are fine for bug
reports — but expect the actual **fix** to land in `magic-modules` and flow
downstream through the bot.

## Why this matters beyond "writing HCL"

Two payoffs for treating Magic Modules as something you read, not just a
black box upstream of `terraform init`:

- **"Is this supported yet?"** is answerable by checking whether a resource's
  YAML exists and what `min_version` it's gated at, instead of guessing from
  `terraform plan` error text or forum posts.
- **Policy preflight inherits the same currency.** Because
  `terraform-google-conversion` generates from the same source on the same
  run, a resource that's brand-new in `google-beta` today already has CAI
  conversion support for `gcloud beta terraform vet` — there's no separate
  "policy tooling catches up later" lag to plan around.
