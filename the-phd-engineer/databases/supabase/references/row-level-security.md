# Row-Level Security: dynamics, performance, testing

RLS is the security boundary for the auto-generated PostgREST API. When a client
calls the API, PostgREST sets transaction-local variables from the JWT and assumes
the `authenticated` (or `anon`) role; Postgres then evaluates **every accessed row**
against the table's policies. **No RLS enabled = the table is public.** Enable it
everywhere you expose data.

```sql
alter table docs enable row level security;
create policy "owner reads" on docs for select
  using ( (select auth.uid()) = user_id );          -- note the subquery (see below)
```

## Performance #1 — force an initPlan (wrap functions in a subquery)

A naive policy `auth.uid() = user_id` re-invokes `auth.uid()` **for every scanned
row** — catastrophic on aggregates/large scans. Wrap the function in a **scalar
`SELECT` subquery**:

```sql
using ( (select auth.uid()) = user_id )
```

This signals the optimizer the value is constant for the query's duration, so it
builds an **initPlan**, evaluates the function **once**, and caches it — dramatically
cutting query time. Apply this to `auth.uid()`, `auth.jwt()`, and any stable function
in a policy.

## Performance #2 — SECURITY DEFINER for relational checks

Multi-tenant policies that verify membership in a **secondary table** (e.g. "is the
user in this workspace?") via `EXISTS`/`IN` cause a **combinatorial explosion** —
Postgres evaluates policies on both the primary and joined table per row.

Fix: put the relational lookup in a **`SECURITY DEFINER`** function. It runs with the
**definer's elevated privileges**, bypassing RLS on the tables it queries, so the
lookup is done once. Return the allowed ids as an array and compare with `= ANY(...)`:

```sql
create function user_teams() returns setof uuid
  language sql security definer stable
  set search_path = ''            -- always pin search_path in SECURITY DEFINER
as $$ select team_id from public.members where user_id = auth.uid() $$;

create policy "team members" on projects for select
  using ( team_id = any (array(select user_teams())) );
```

Query times on million-row tables then scale **linearly** and resolve in
milliseconds instead of timing out. (Security note: keep SECURITY DEFINER functions
minimal, `stable`, and with a pinned `search_path` to avoid privilege-escalation
via a hijacked schema.)

## Combine with cheap claims

Pair RLS with the **Custom Access Token Hook** (see auth reference): read the role
from the JWT (`auth.jwt() ->> 'user_role'`) instead of joining `user_roles` per
request. Gate sensitive tables on MFA via `(select auth.jwt() ->> 'aal') = 'aal2'`.

## Testing — pgTAP in CI (non-negotiable)

RLS bugs are silent data leaks. Supabase integrates **pgTAP** for SQL unit tests.
Mock JWT claims inside a transactional test block and assert users can't read/mutate
unauthorized rows:

```sql
begin;
select plan(1);
set local role authenticated;
set local request.jwt.claim.sub = 'test-user-uuid';
select is_empty(
  $$ select * from docs where user_id <> 'test-user-uuid' $$,
  'user cannot see other users rows');
select * from finish();
rollback;
```

Run these in **ephemeral, isolated DB environments on every commit** so insecure
policy changes are blocked from reaching production.

## Topic-wise official reference URLs

- Row Level Security — https://supabase.com/docs/guides/database/postgres/row-level-security
- RLS performance & best practices — https://supabase.com/docs/guides/troubleshooting/rls-performance-and-best-practices-Z5Jjwv
- Securing your data — https://supabase.com/docs/guides/database/secure-data
- Postgres roles — https://supabase.com/docs/guides/database/postgres/roles
- Testing overview (pgTAP) — https://supabase.com/docs/guides/local-development/testing/overview
