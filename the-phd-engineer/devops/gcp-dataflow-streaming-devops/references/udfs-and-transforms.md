# UDFs and custom transforms — JavaScript/Python business logic without recompiling

Table of contents: [Why UDFs](#why-udfs) · [JavaScript UDFs](#javascript-udfs) · [Python UDFs](#python-udfs) · [Error handling and DLQ routing](#error-handling-and-dlq-routing) · [Performance](#performance) · [Testing](#testing) · [DLQ pattern in raw Beam code](#dlq-pattern-in-raw-beam-code) · [PII masking](#pii-masking)

## Why UDFs

Every Google-provided template that touches record content (Pub/Sub-to-BigQuery, Kafka-to-BigQuery, GCS-Text-to-BigQuery, the CDC templates) accepts an optional user-defined function: a short JavaScript or Python snippet, stored as a plain file in GCS, that the template's Java pipeline invokes per-element to parse dates, mask PII, flatten nested JSON, drop or reshape fields — without you forking the template's Java source or maintaining your own build. The trade lines up with the classic-vs-Flex distinction in `references/templates-classic-vs-flex.md`: reach for a UDF when the template's I/O and error-handling scaffolding is already right and you only need to inject content transformation; fork/write custom code when you need a different source, sink, or windowing strategy the template doesn't expose.

## JavaScript UDFs

**Signature** — one function, one string in, one string (or `null`) out, both JSON-encoded:
```javascript
function transform(inJson) {
  var obj = JSON.parse(inJson);

  // Parse a date field into ISO 8601.
  obj.event_date = new Date(obj.raw_timestamp).toISOString();

  // Flatten one level of nesting.
  if (obj.address) {
    obj.city = obj.address.city;
    obj.zip = obj.address.zip;
    delete obj.address;
  }

  return JSON.stringify(obj);
}
```
Returning `null` drops the record silently (use this deliberately for filtering, not for error cases — see error handling below).

**Execution engine: Nashorn, not Node.js.** Templates run JS UDFs on the JVM's Nashorn engine, which is ES5.1 (with some ES6) and **not** a Node.js environment — no `console.log`, no `require`, no npm packages, no `Number.isNaN` (use the global `isNaN` instead), no filesystem or network access. Write UDFs assuming only core ECMAScript plus `JSON.parse`/`JSON.stringify`.

Template parameters: `javascriptTextTransformGcsPath` (the `gs://` path to the `.js` file), `javascriptTextTransformFunctionName` (the function to invoke — lets one file hold multiple named transforms for different templates/environments), `javascriptTextTransformReloadIntervalMinutes` (how often a long-running streaming job re-fetches the file from GCS to pick up edits without a redeploy — `0` disables hot-reload, the default if unset).

## Python UDFs

**Signature**, same string-in/string-out JSON convention:
```python
import json

def transform(inJson):
    obj = json.loads(inJson)
    obj["masked_email"] = mask(obj.pop("email", ""))
    return json.dumps(obj)

def mask(value):
    if "@" not in value:
        return value
    local, domain = value.split("@", 1)
    return local[0] + "***@" + domain
```
Template parameters mirror the JS pair: `pythonTextTransformGcsPath`, `pythonTextTransformFunctionName`.

**Constraint: standard library and Apache Beam dependencies only** — templates do not `pip install` anything for you at UDF-execution time, so `requests`, `pandas`, or any third-party package is unavailable inside the UDF sandbox. If a transform genuinely needs a third-party library, that's a signal to write a custom `ParDo`/pipeline (bundled with its own dependencies via Flex Template packaging) instead of a UDF.

## Error handling and DLQ routing

A UDF that throws (JS) or raises (Python) does not crash the pipeline — the template catches the exception per-element and routes that element to the template's dead-letter destination (commonly a BigQuery table suffixed `_error_records`, or whatever table you name via the template's `outputDeadletterTable` parameter). This is the correct way to reject a malformed record: **throw**, don't try to encode "this failed" into the return value.
```javascript
function transform(inJson) {
  var obj = JSON.parse(inJson);
  if (!obj.user_id) {
    throw new Error("missing user_id");   // routed to the template's DLQ, pipeline keeps running
  }
  return JSON.stringify(obj);
}
```
Returning `null` and throwing are semantically different and both legitimate: `null` means "intentionally drop, not an error" (e.g., filtering out test traffic); throwing means "this element is bad, capture it for investigation."

## Performance

UDFs execute **inside the SDK harness, once per element**, on the JVM's Nashorn engine (JS) or the Python worker process (Python) — there is no batching, caching, or connection pooling available to you inside the UDF itself, so:
- Avoid anything that would imply I/O (network calls, file reads) — not supported for JS/Nashorn, and even where technically reachable from a Python UDF's stdlib, a per-element network call at streaming throughput will bottleneck the pipeline long before Dataflow's own scaling helps.
- `javascriptTextTransformReloadIntervalMinutes` costs a GCS read per interval per worker, not per element — safe to enable for iterative development, but there's no reason to set it below the interval you actually expect to edit the file.
- For genuinely hot-path, high-throughput transforms, a compiled `DoFn` in the template's native language will outperform a UDF; treat UDFs as "business logic that changes often and isn't the throughput bottleneck," not as the place to put your heaviest per-record computation.

## Testing

**JavaScript**, locally via Cloud Shell's bundled JDK (Nashorn ships with the JDK, invoked through `jjs`):
```bash
jjs --language=es6
jjs> load("transform.js");
jjs> var testInput = JSON.stringify({user_id: "123", raw_timestamp: "2026-07-18T00:00:00Z"});
jjs> var result = transform(testInput);
jjs> print(JSON.parse(result));
```
**Python** — just call the function directly in a unit test; nothing Dataflow-specific about testing the pure-function logic in isolation:
```python
def test_transform_masks_email():
    result = json.loads(transform(json.dumps({"email": "alice@example.com"})))
    assert result["masked_email"] == "a***@example.com"
```
For pipeline-level testing beyond the UDF itself — verifying windowing/triggering/state behavior end to end without a live streaming source — use Beam's `TestStream` (`references/beam-model-windowing.md` covers the windowing model `TestStream` exercises) in a `DirectRunner` unit test before ever deploying to Dataflow.

## DLQ pattern in raw Beam code

Templates give you dead-lettering for free; hand-written pipelines need to build it explicitly with a multi-output `ParDo` and `TupleTag`s:
```java
TupleTag<Output> mainTag = new TupleTag<>() {};
TupleTag<Failure> failureTag = new TupleTag<>() {};

PCollectionTuple results = input.apply(ParDo.of(new DoFn<Input, Output>() {
  @ProcessElement
  public void process(@Element Input in, MultiOutputReceiver out) {
    try {
      out.get(mainTag).output(transform(in));
    } catch (Exception e) {
      out.get(failureTag).output(Failure.of(in, e));
    }
  }
}).withOutputTags(mainTag, TupleTagList.of(failureTag)));

results.get(mainTag).apply(...);   // happy path
results.get(failureTag).apply(BigQueryIO.<Failure>write().to("project:dataset.pipeline_dlq")...);
```
Route DLQ output to whatever your team actually monitors and can act on — a BigQuery table (queryable, easy to build alerting views over), a Pub/Sub topic (if downstream reprocessing is itself another streaming consumer), or GCS (cheap, batch-reprocessing-friendly). Two-level DLQ design is standard for a GCP streaming pipeline: a **Pub/Sub-level DLQ** (the subscription's own dead-letter topic, for messages Pub/Sub itself can't get acknowledged after `maxDeliveryAttempts`) catches delivery failures upstream of Dataflow entirely, while the **application-level DLQ** above catches records Dataflow received but couldn't process. Alert on DLQ growth rate, not just absolute size — a sudden spike usually means an upstream schema change or a bad deploy, not a slow trickle of one-off bad records.

## PII masking

Simple, deterministic masking (redact, truncate, format-preserving hash) is a fine fit for a UDF:
```javascript
function transform(inJson) {
  var obj = JSON.parse(inJson);
  if (obj.ssn) {
    obj.ssn = "***-**-" + obj.ssn.slice(-4);   // keep last 4 digits only
  }
  if (obj.email) {
    var parts = obj.email.split("@");
    obj.email = parts[0].charAt(0) + "***@" + parts[1];
  }
  return JSON.stringify(obj);
}
```
For anything beyond hand-rolled regex/substring masking — proper PII *detection* (finding PII you didn't know was there), format-preserving encryption, tokenization with a reversible vault, or compliance-grade classification — reach for **Sensitive Data Protection** (Cloud DLP's current product name) as a pipeline stage instead of reinventing detection logic in a UDF; it has a dedicated Beam/Dataflow integration path (`DlpDeidentifyText` and related transforms in the `google-cloud-dlp` client, invoked from a custom `DoFn`) rather than being a UDF-shaped feature itself.
