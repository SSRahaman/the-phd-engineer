# Storage — S3-compatible objects secured by Postgres RLS

Supabase Storage is **S3-compatible** but stores all file **metadata in the Postgres
`storage` schema** — so you secure binaries with the **same RLS logic** as rows. A
CDN fronts delivery (edge caching), plus an on-the-fly **Image Transformation**
service (resize/format/compress).

## RLS on `storage.objects` (secure by default)

Storage denies **all** reads/writes until a policy on `storage.objects` allows them.
Write policies with the provided helper functions:
- `storage.filename()`, `storage.extension()` — e.g. restrict MIME/extension on upload.
- `storage.foldername()` — enforce path boundaries (e.g. a user may only write under
  `userId/...`).

```sql
create policy "users upload to their own folder"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'user-files'
  and (storage.foldername(name))[1] = (select auth.uid())::text
);
```

**Operation filters (avoid "security bleed"):** several HTTP actions all map to the
underlying `SELECT` privilege, so a naive read policy can accidentally expose
`list`. Use operation filters — e.g. `storage.allow_any_operation(array['object.get_authenticated'])`
— to permit **download** while denying **list**, keeping private directories
undiscoverable.

## The folder/prefix limitation (big one)

Storage has **no real filesystem directories** — like S3, "folders" are just **key
prefixes**. Consequences:
- **Recursive folder ops** (rename/secure/delete a whole tree) are inherently
  inefficient and have **no inherited access-control propagation**.
- **Best practice for document-management systems:** lift the folder hierarchy **out
  of storage** and model it in **relational Postgres tables** — map
  `storage.objects.id` (UUID) into a parent/child table. Then batch folder ops and
  **cascading hierarchical RLS** become fast SQL joins.

## Pagination at scale — RPC over `.list()`

`supabase.storage.list()` gets slow at scale (the REST endpoint generically traverses
the prefix hierarchy). For bulk retrieval, write custom **PL/pgSQL functions that
query `storage.objects` directly** and call them via **RPC** — fast pagination and
precise metadata extraction.

## Topic-wise official reference URLs

- Storage overview — https://supabase.com/docs/guides/storage
- Access control (policies) — https://supabase.com/docs/guides/storage/security/access-control
- Storage helper functions — https://supabase.com/docs/guides/storage/schema/helper-functions
- Folder ops & hierarchical RLS challenges — https://supabase.com/docs/guides/troubleshooting/supabase-storage-inefficient-folder-operations-and-hierarchical-rls-challenges-b05a4d
- Storage scaling/optimizations — https://supabase.com/docs/guides/storage/production/scaling
