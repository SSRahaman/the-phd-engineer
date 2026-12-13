# Data modeling & schema design

Schema flexibility shifts design from **normalization** to **access patterns**. Golden
rule: **data accessed together is stored together.**

## Embed vs reference

- **Embed** (denormalize — nest sub-docs/arrays in the parent): one disk seek, one
  round-trip, no joins. Ideal for **1:1** and **1:few**. Constraint: the **16 MB BSON
  document limit** — don't embed unbounded/large arrays.
- **Reference** (normalize — separate collections linked by `ObjectId`): for
  **1:many**, **many:many**, unbounded arrays, or data updated/accessed
  independently. Join at read time with the **`$lookup`** aggregation stage
  (server-side left outer join).

Decision heuristic: embed when the child has no life of its own and the pair is read
together; reference when the child is large, unbounded, shared, or independently
mutated.

## Schema design patterns

| Pattern | Use case | Benefit | Trade-off |
|---|---|---|---|
| **Bucket** | time-series / IoT / analytics | groups sequential readings into one "bucket" doc → far fewer docs + index entries; enables pre-aggregation | app logic to manage bucket boundaries (e.g. new bucket per 1,000 readings) |
| **Outlier** | viral/social (99.9% normal, 0.1% huge) | optimizes for the common case; overflow the rare giants into secondary docs flagged `has_extras` | conditional fetch logic for outliers |
| **Subset** | show a hot slice (e.g. 5 latest comments) | embed only the frequently-read subset; reference the rest | extra round-trip for historical data |
| **Computed** | read-heavy aggregates (avg rating) | pre-compute expensive metrics at write time → sub-ms reads | costlier writes; consistency management |
| **Polymorphic** | product catalogs, CMS | similar-but-differing docs in one collection, unified queries | validation needs a `type` discriminator |
| **Approximation** | counters (page views) | write periodically (e.g. every 100 views) → saves write I/O | approximate values |
| **Schema Versioning** | zero-downtime migration | old + new shapes coexist via a `schema_version` field | app handles multiple versions |

Modern MongoDB also has **native time-series collections** (purpose-built for the
bucket use case) — prefer them over hand-rolled buckets when available.

## Schema validation (`$jsonSchema`)

Flexible ≠ unvalidated. Enforce types, ranges, regex, and required fields at the DB
with `$jsonSchema` on the collection:

```js
db.createCollection("orders", { validator: { $jsonSchema: {
  bsonType: "object",
  required: ["_id", "customerId", "total"],
  properties: {
    total: { bsonType: "decimal", minimum: 0 },
    status: { enum: ["new","paid","shipped"] }
  }
}}})
```

Two knobs (set at creation or via `collMod`):
- **`validationLevel`** — `strict` (all inserts/updates must comply) vs **`moderate`**
  (rules apply only to new inserts + updates of already-valid docs → safely skips
  legacy invalid docs).
- **`validationAction`** — `error` (reject the write) vs `warn` (accept but log a
  violation for auditing).

Note: applying stricter rules via `collMod` to a `strict` collection can
**immediately invalidate** previously-valid docs on their next update.

## Topic-wise official reference URLs

- Data modeling — https://www.mongodb.com/docs/manual/data-modeling/
- Document databases (embed vs reference) — https://www.mongodb.com/resources/basics/databases/document-databases
- Design patterns — https://www.mongodb.com/docs/manual/data-modeling/design-patterns/
- Outlier pattern — https://www.mongodb.com/company/blog/building-with-patterns-the-outlier-pattern
- Schema validation — https://www.mongodb.com/docs/manual/core/schema-validation/
- Modify schema validation — https://www.mongodb.com/docs/manual/core/schema-validation/update-schema-validation/
