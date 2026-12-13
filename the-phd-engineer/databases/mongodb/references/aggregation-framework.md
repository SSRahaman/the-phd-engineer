# The aggregation framework

Aggregation is a **Turing-complete stream-processing pipeline** for analysis,
transformation, and multi-document computation — the modern replacement for the
deprecated Map-Reduce. Documents flow through **stages**, each transforming the stream
and piping to the next.

## Core stages

- **`$match`** — filter the stream. **Place it first**: it uses **B-tree indexes** to
  shrink the working set entering the pipeline (the single biggest perf lever).
- **`$group`** — combine docs by a `_id` group key; accumulators `$sum`, `$avg`,
  `$min`/`$max`, `$first`/`$last`, `$push`, `$addToSet`.
- **`$unwind`** — deconstruct an array field → one output doc per element (flatten
  before grouping on array elements).
- **`$lookup`** — server-side **left outer join** to another collection (sharded or
  not).
- **`$facet`** — run **multiple sub-pipelines in parallel** over the same input →
  multi-dimensional analytics in one query.
- **`$project` / `$set` / `$unset` / `$addFields`** — reshape documents.
- **`$sort`, `$limit`, `$skip`, `$count`** — ordering + pagination.
- **Output:** terminate with **`$out`** (replace a whole target collection) or
  **`$merge`** (flexible upsert/merge into an existing collection based on logic).

```js
db.orders.aggregate([
  { $match: { status: "paid", ts: { $gte: ISODate("2026-01-01") } } }, // indexed, first
  { $group: { _id: "$customerId", total: { $sum: "$amount" }, n: { $sum: 1 } } },
  { $sort:  { total: -1 } },
  { $limit: 20 },
])
```

## The optimizer

MongoDB reshapes pipelines before execution:
- **Projection optimization** — figures out which fields the final output needs and
  discards the rest early to save memory.
- **Sequence optimization** — reorders stages, e.g. **pushes `$match` ahead of
  `$project`** so filtering happens before expensive projection.
- **Coalescence** — merges consecutive same-type stages (e.g. two `$skip`) into one.

You still help it: put `$match`/`$sort` early and index-backed; don't compute fields
you then filter away.

## Memory limits

- Each stage is capped at **100 MB RAM**. A large `$group`/`$sort` exceeding it
  **errors** unless you set **`allowDiskUse: true`**, which spills intermediate data
  to temp files (slower, but completes).
- An index-supported `$sort` **before** grouping avoids the in-memory sort entirely —
  prefer it over `allowDiskUse`.

## Pipeline updates

`updateOne`/`updateMany` accept an **aggregation pipeline** (with `$set`, `$unset`,
`$replaceRoot`), enabling **conditional, server-side updates** that derive a field's
new value from other fields in the same document — no read-modify-write round trip.

```js
db.users.updateMany({}, [
  { $set: { fullName: { $concat: ["$first", " ", "$last"] } } }
])
```

## Topic-wise official reference URLs

- Aggregation operations — https://www.mongodb.com/docs/manual/aggregation/
- Aggregation pipeline — https://www.mongodb.com/docs/manual/core/aggregation-pipeline/
- Pipeline stages — https://www.mongodb.com/docs/manual/reference/mql/aggregation-stages/
- `$group` — https://www.mongodb.com/docs/manual/reference/operator/aggregation/group/
- Pipeline optimization — https://www.mongodb.com/docs/manual/core/aggregation-pipeline-optimization/
- Updates with aggregation pipeline — https://www.mongodb.com/docs/manual/tutorial/update-documents-with-aggregation-pipeline/
