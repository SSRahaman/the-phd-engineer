# Streaming to BigQuery — Storage Write API, CDC, Pub/Sub, and Kafka

Table of contents: [BigQueryIO write methods](#bigqueryio-write-methods) · [Configuring Storage Write API](#configuring-storage-write-api) · [Two independent exactly-once axes](#two-independent-exactly-once-axes) · [Storage Write API mechanics and quota](#storage-write-api-mechanics-and-quota) · [Pub/Sub → BigQuery](#pubsub--bigquery) · [Native BigQuery CDC (UPSERT/DELETE)](#native-bigquery-cdc-upsertdelete) · [Debezium-style staging-table CDC](#debezium-style-staging-table-cdc-older-pattern) · [Kafka → BigQuery](#kafka--bigquery) · [Dedup patterns](#dedup-patterns)

## BigQueryIO write methods

`BigQueryIO.write()` (Java) / `WriteToBigQuery` (Python) supports four write methods; the connector's own default depends on whether the input is bounded:

| Method | Semantics | Latency | Notes |
|---|---|---|---|
| `FILE_LOADS` | Exactly-once | Minutes (batched load jobs) | Default for **bounded** input. Cheapest per-byte; no streaming buffer. |
| `STREAMING_INSERTS` | At-least-once, rare duplicates | Seconds | Default for **unbounded** input if no method is set. Legacy `tabledata.insertAll` under the hood — **do not choose this deliberately for new pipelines**, it's strictly worse than Storage Write API on cost, throughput, and correctness. |
| `STORAGE_WRITE_API` | **Exactly-once** | Seconds | The modern default recommendation for streaming writes. Requires Beam 2.36.0+. |
| `STORAGE_API_AT_LEAST_ONCE` (Java) / `STORAGE_WRITE_API` + `use_at_least_once=True` (Python) | At-least-once, possible duplicates | Lowest latency, cheapest of the Storage Write API pair | Trade correctness for throughput/cost when the sink or downstream can dedup, or duplicates are tolerable. |

Java's `BigQueryIO.Write.Method` enum has five values including `DEFAULT` (`FILE_LOADS` if bounded, `STREAMING_INSERTS` if unbounded — i.e., **you must explicitly opt into Storage Write API**, it is not chosen automatically even today). Python's `WriteToBigQuery.Method` only defines `DEFAULT`, `STREAMING_INSERTS`, `FILE_LOADS`, `STORAGE_WRITE_API` — there is **no separate Python enum value** for at-least-once; instead pass `method=WriteToBigQuery.Method.STORAGE_WRITE_API` together with `use_at_least_once=True`. This Java/Python asymmetry (two enum values vs. one enum value + a boolean) is easy to get wrong when porting a pipeline between languages — check which one you actually have wired up.

## Configuring Storage Write API

**Java, exactly-once:**
```java
WriteResult result = events.apply(BigQueryIO.<Event>write()
    .to("my-project:dataset.events")
    .withFormatFunction(Event::toTableRow)
    .withMethod(BigQueryIO.Write.Method.STORAGE_WRITE_API)
    .withTriggeringFrequency(Duration.standardSeconds(5))
    .withNumStorageWriteApiStreams(4)          // or...
    .withAutoSharding()                         // ...let Dataflow pick stream count dynamically (recommended)
    .withCreateDisposition(CreateDisposition.CREATE_IF_NEEDED)
    .withWriteDisposition(WriteDisposition.WRITE_APPEND));

// Failed rows never silently vanish — route them to a DLQ (see references/udfs-and-transforms.md).
result.getFailedStorageApiInserts()
    .apply(MapElements.into(TypeDescriptors.strings())
        .via(f -> f.getErrorMessage()))
    .apply(BigQueryIO.<String>write().to("my-project:dataset.events_dlq")...);
```
`withTriggeringFrequency` is what makes exactly-once actually cheap: it batches appends into a committed-stream flush every N seconds instead of one RPC per element. Google's own guidance: call `withAutoSharding()` rather than hand-picking `withNumStorageWriteApiStreams()` for most pipelines — a fixed stream count either under-provisions (throughput ceiling) or over-provisions (wastes quota) as traffic varies.

**Java, at-least-once (cheaper/lower-latency):**
```java
.withMethod(BigQueryIO.Write.Method.STORAGE_API_AT_LEAST_ONCE)
```
(No `withTriggeringFrequency` needed — at-least-once mode has no commit-batching knob the same way.)

**Python, exactly-once:**
```python
events | "WriteToBQ" >> beam.io.WriteToBigQuery(
    table='my-project:dataset.events',
    schema=table_schema,
    method=beam.io.WriteToBigQuery.Method.STORAGE_WRITE_API,
    triggering_frequency=5,
    with_auto_sharding=True,
    create_disposition=beam.io.BigQueryDisposition.CREATE_IF_NEEDED,
    write_disposition=beam.io.BigQueryDisposition.WRITE_APPEND)
```

**Python, at-least-once:**
```python
    method=beam.io.WriteToBigQuery.Method.STORAGE_WRITE_API,
    use_at_least_once=True,
```

## Two independent exactly-once axes

This is the single most-conflated topic in Dataflow-to-BigQuery pipelines, and worth stating explicitly because the two knobs are **orthogonal and both need setting deliberately**:

1. **BigQueryIO's write method** (above) — controls whether *writes to the BigQuery table* are exactly-once or at-least-once.
2. **Dataflow's own pipeline-level streaming mode** — controls whether *the pipeline's internal shuffles/state/dedup* run with exactly-once or at-least-once processing guarantees, independent of any particular sink. Exactly-once (the default) uses deterministic key-based shuffling and persistent-store reads to deduplicate; at-least-once skips that machinery entirely and uses a least-loaded-key shuffle strategy, which is materially cheaper and more resilient to stragglers but can itself introduce duplicates upstream of your sink.

Enable Dataflow's at-least-once pipeline mode:

| SDK | Flag |
|---|---|
| Java | `--dataflowServiceOptions=streaming_mode_at_least_once` |
| Python / Go | `--dataflow_service_options=streaming_mode_at_least_once` |
| gcloud (classic or Flex template run) | `--additional-experiments=streaming_mode_at_least_once` |

The exactly-once mode is the default and needs no flag; `streaming_mode_at_least_once` and `streaming_mode_exactly_once` are mutually exclusive, GA, and **require Streaming Engine with resource-based billing** (enabling at-least-once mode turns this on automatically). Google's own published guidance and a widely-cited internal case (Spotify) report **up to 50–70% cost reduction** for compatible ETL-shaped streaming jobs from this switch alone — treat that figure as directional, not a guarantee, and validate against your own job's cost before and after.

**When it's safe to combine at-least-once + at-least-once** (both axes): map-only/idempotent ETL, a sink with its own dedup (BigQuery CDC upsert by primary key, or a downstream `MERGE`), or Pub/Sub-sourced pipelines where read-side straggler latency dominates your cost. **When to keep both exactly-once**: exact aggregation results (counts/sums that must not double-count), non-idempotent per-element side effects, or correctness-critical pipelines (fraud/financial) where a duplicate is a real defect, not a cosmetic one.

## Storage Write API mechanics and quota

The Storage Write API is stream-based: the **default stream** (at-least-once, no explicit creation, data visible immediately — what `STORAGE_WRITE_API`/`STORAGE_API_AT_LEAST_ONCE` use under the hood for a normal Dataflow write) versus **application-created streams** in `pending` (buffer until an explicit atomic commit — a load-job alternative for batch), `committed` (records visible as written, supports the offset-based exactly-once path), or `buffered` (row-level commits with buffering — primarily used internally by the Beam BigQuery connector, not something you create directly). Exactly-once correctness comes from **client-supplied per-record offsets within a stream**: BigQuery never double-applies two appends carrying the same offset, so a retried append is naturally idempotent — this is what `STORAGE_WRITE_API`'s exactly-once guarantee is actually built on, not magic.

**Quota exhaustion is a real, documented failure mode at scale.** A streaming pipeline using auto-sharding/autoscaling against a **large number of distinct destination tables**, or a **batch** pipeline using `STORAGE_WRITE_API` at 1,000+ vCPUs (Beam does not throttle the number of write streams a batch `STORAGE_WRITE_API` job opens), can exhaust the project's Storage Write API stream quota. Fixes: switch to `STORAGE_API_AT_LEAST_ONCE`/`use_at_least_once=True` (uses the shared default stream instead of per-shard streams), reduce destination-table cardinality, or request a quota increase and monitor `bigquerystorage.googleapis.com` quota metrics proactively rather than reactively. Roughly budget **≥1 MBps of throughput per open connection** when estimating how many streams/connections a given ingest rate needs; maintain a connection pool rather than opening a fresh connection per write batch.

## Pub/Sub → BigQuery

**`PubSubCdcToBigQuery`** (`v2/pubsub-cdc-to-bigquery` in DataflowTemplates) ingests from a Pub/Sub subscription, optionally runs a JS/Python UDF, and writes to BigQuery — despite the name, its actual mechanism is **schema auto-mapping with dead-lettering**, not BigQuery's native `_CHANGE_TYPE` UPSERT/DELETE path described below: it auto-creates destination tables/columns as new fields appear (`autoMapTables`) and routes anything it can't apply to `outputDeadletterTable`. Key parameters: `inputSubscription`, `outputDatasetTemplate`/`outputTableNameTemplate` (support `{field}` templating so one subscription can fan out to many tables/datasets by message content), `outputDeadletterTable`, `autoMapTables`, `schemaFilePath` (a GCS-hosted schema to constrain auto-mapping), plus the standard `javascriptTextTransformGcsPath`/`pythonTextTransformGcsPath` UDF pair. Build/run:
```bash
gcloud dataflow flex-template run pubsub-cdc-job \
  --template-file-gcs-location=gs://dataflow-templates-us-central1/latest/flex/PubSub_CDC_to_BigQuery \
  --region=us-central1 \
  --parameters=inputSubscription=projects/my-project/subscriptions/cdc-sub,\
outputDatasetTemplate=analytics,outputTableNameTemplate={table_name},\
outputDeadletterTable=my-project:analytics.cdc_dlq,autoMapTables=true
```

For the simpler non-CDC case (fixed schema, no auto-mapping) use the plain **`PubSub Subscription to BigQuery`** / **`PubSub Topic to BigQuery`** templates instead — smaller surface area, same UDF support.

## Native BigQuery CDC (UPSERT/DELETE)

This is BigQuery's own row-mutation feature (distinct from any Dataflow template) and the mechanism to reach for when you actually want row-level upsert/delete semantics, not schema auto-mapping:

- The destination table needs a **primary key** (composite keys up to 16 columns; `PRIMARY KEY NOT ENFORCED` — BigQuery does not enforce uniqueness, your write path must guarantee it), and is **recommended** (not required) to be **clustered on the same columns as the primary key**.
- Write through the Storage Write API's **default stream**, in **protobuf** format, with `_CHANGE_TYPE` set per row to `UPSERT` or `DELETE` (no other values are accepted). An optional `_CHANGE_SEQUENCE_NUMBER` (hex string, up to four `/`-separated sections) resolves out-of-order writes to the same key deterministically — without it, BigQuery falls back to "latest system ingestion time wins," which is wrong the instant your pipeline reorders records (which Beam does not guarantee against).
- Java, via `BigQueryIO`'s row-mutation API:
```java
BigQueryIO.<OrderMutation>write()
    .to(tableRef)
    .withCreateDisposition(CreateDisposition.CREATE_NEVER)   // table must pre-exist with a PK
    .withWriteDisposition(WriteDisposition.WRITE_APPEND)      // WRITE_TRUNCATE is rejected on CDC tables
    .withMethod(BigQueryIO.Write.Method.STORAGE_API_AT_LEAST_ONCE)
    .withFormatFunction(new OrderMutationToTableRow())
    .withRowMutationInformationFn(m -> m.getMutationInformation());  // supplies UPSERT/DELETE + sequence number
```
- **`CREATE_NEVER` is mandatory** — the connector cannot create a table with a primary-key constraint for you; pre-create it with `bq mk` / Terraform / DDL.
- **UPSERT requires the complete row**, every column, not a sparse partial update — if your source only emits changed fields (a common CDC-tool default), reconstruct the full row before writing (e.g., using Spanner's `NEW_ROW` capture mode, or a stateful `DoFn` that maintains last-known-row-per-key).
- CDC-enabled tables **reject `DELETE`/`UPDATE`/`MERGE` DML** — mutation must go through `_CHANGE_TYPE`, not SQL.
- Tables with active CDC are capped at **2,000 top-level columns**.
- **Python SDK support lags Java here** — community reports (Google Developer forums, mid-2020s) describe the Python Beam SDK lacking full row-mutation support for BigQuery CDC that Java has; if you need native CDC UPSERT from a Python pipeline, verify your exact Beam version supports `withRowMutationInformationFn`'s Python equivalent before committing to the design, or write that leg of the pipeline in Java.
- `max_staleness` on the destination table lets BigQuery apply buffered upserts lazily (within roughly "2× the max apply latency + buffer") to cut query cost/latency at the price of read staleness — a knob worth knowing about, not something Dataflow itself configures.

## Debezium-style staging-table CDC (older pattern)

The purpose-built Debezium-sourced templates — **Change Data Capture from MySQL to BigQuery using Debezium and Pub/Sub**, and its PostgreSQL sibling — predate BigQuery's native `_CHANGE_TYPE` support and use a different, older architecture: Debezium publishes raw insert/update/delete change events to Pub/Sub (not yet in BigQuery's `_CHANGE_TYPE` shape), and the Dataflow pipeline (built on the shared `v2/cdc-parent` library) writes them to a **staging table**, then periodically applies a **MERGE** into a **replica table** on an `updateFrequencySecs` interval (default 300s). Explicit, documented limitations: **no support for primary-key updates**, and **no schema-change handling** — a source DDL change requires manual intervention. Prefer the native `_CHANGE_TYPE` UPSERT path above for anything greenfield; reach for the Debezium templates only when you're already standardized on Debezium-to-Pub/Sub and don't want to re-plumb the CDC source side.

## Kafka → BigQuery

`ApacheKafkaToBigQuery` (`v2/kafka-to-bigquery`) reads a Kafka topic (self-managed cluster or **Google Cloud Managed Service for Apache Kafka**), optional UDF, writes to BigQuery with the same Storage Write API knobs as above, dead-lettering failures.

Representative parameters (exact set — verify current README for the version you're pinning to, this template's parameter surface has grown fastest of all the CDC-adjacent templates):
- **Source**: `readBootstrapServerAndTopic` (or split `bootstrapServers`/`inputTopics`), `messageFormat` (`JSON`, `AVRO_BINARY_ENCODING`, `AVRO_CONFLUENT_WIRE_FORMAT`), `kafkaReadOffset`, `consumerGroupId`, `enableCommitOffsets`, `persistKafkaKey`.
- **Kafka auth** (`kafkaReadAuthenticationMode`): `NONE`, `SASL_PLAIN`, `SASL_SCRAM_512`, `TLS`, or **`APPLICATION_DEFAULT_CREDENTIALS`** — the last one is specific to **Google Cloud Managed Service for Apache Kafka** and uses the worker's own IAM identity instead of secrets at all; for external/self-hosted Kafka use `SASL_SCRAM_512` or `TLS` with credentials in Secret Manager (`kafkaReadUsernameSecretId`, `kafkaReadPasswordSecretId`, `kafkaReadKeystoreLocation`/`kafkaReadTruststoreLocation` + matching `*PasswordSecretId` fields) — treat `SASL_PLAIN` as test-only, it puts a plaintext credential on the wire to the broker.
- **Schema registry** (for Avro): `schemaFormat`, `confluentAvroSchemaPath`/`binaryAvroSchemaPath`, `schemaRegistryConnectionUrl`, `schemaRegistryAuthenticationMode` + matching secret/keystore parameters.
- **BigQuery output**: `outputTableSpec` (or `writeMode=SINGLE_TABLE_NAME`/`DYNAMIC_TABLE_NAMES` with `outputProject`/`outputDataset`/`bqTableNamePrefix` for schema-per-topic fan-out), `createDisposition`, `writeDisposition`, `outputDeadletterTable` (defaults to `{outputTableSpec}_error_records` if unset — don't rely on the default in production, name it explicitly so DLQ tables land where your monitoring expects them).
- **Storage Write API**: `useStorageWriteApi`, `useStorageWriteApiAtLeastOnce`, `numStorageWriteApiStreams`, `storageWriteApiTriggeringFrequencySec`, `useAutoSharding`.
- **UDF**: `javascriptTextTransformGcsPath`/`javascriptTextTransformFunctionName`/`javascriptTextTransformReloadIntervalMinutes`.

```bash
gcloud dataflow flex-template run kafka-to-bq-job \
  --template-file-gcs-location=gs://dataflow-templates-us-central1/latest/flex/Kafka_to_BigQuery \
  --region=us-central1 \
  --parameters=readBootstrapServerAndTopic=projects/my-project/locations/us-central1/clusters/my-cluster/topics/events,\
kafkaReadAuthenticationMode=APPLICATION_DEFAULT_CREDENTIALS,\
messageFormat=JSON,writeMode=SINGLE_TABLE_NAME,\
outputTableSpec=my-project:analytics.events,\
outputDeadletterTable=my-project:analytics.events_dlq,\
useStorageWriteApi=true,useAutoSharding=true
```

A widely-shared June 2026 community write-up ("Navigating the Dataflow Runner Dilemma," Google Cloud community on Medium) reports a case where upgrading a Java Kafka pipeline from Beam 2.62→2.68 (moving onto the Portable Runner, formerly "Runner v2," by default) regressed Kafka→sink latency from under 5 seconds to roughly 2.5 minutes, attributed to KafkaIO's Splittable-DoFn implementation routing every record claim through the Fn API's SDK-harness boundary. The suggested mitigation was pinning the **Non-Portable Runner** (`--experiments=disable_portable_runner`, or `enable_streaming_java_runner` on Beam 2.74+) for latency-critical Java+Kafka jobs and tuning `unboundedReaderMaxReadTimeMs=500` for tighter bundle commits. Treat this as a single practitioner report, not an official regression notice — if you see a similar latency cliff after a Beam upgrade on a Java+Kafka streaming job, it's a documented enough pattern to be worth testing the Non-Portable Runner as a comparison point, but confirm behavior against your own pinned SDK version rather than assuming it still applies. See `references/ops-autoscaling-reliability.md` for the full Portable-Runner-vs-Non-Portable-Runner naming and default-enablement rules.

## Dedup patterns

Even with exactly-once BigQueryIO writes, duplicates can originate upstream (a producer retry, an at-source at-least-once Pub/Sub redelivery feeding an otherwise-exactly-once pipeline). Layered defenses, cheapest first:
1. **Storage Write API offsets** (automatic with `STORAGE_WRITE_API`) — dedupes retries of the *same* Dataflow-to-BigQuery append; does not dedupe two genuinely different upstream messages carrying the same business key.
2. **BigQuery CDC UPSERT by primary key** (above) — the strongest option when your data has a natural key; a duplicate upstream event just re-applies the same UPSERT, which is a no-op.
3. **Windowed `Distinct`/`Combine` on a business key** inside the pipeline before the sink — bounded by `allowedLateness`; a duplicate arriving after the window closes slips through.
4. **Downstream `MERGE`/dedup view** in BigQuery (e.g., `ROW_NUMBER() OVER (PARTITION BY business_key ORDER BY event_time DESC) = 1`) — a last-resort catch-all, but it's a query-time cost paid on every read unless materialized.
