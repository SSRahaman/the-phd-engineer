# Apache Beam programming model — PCollections, windowing, triggers, state, side inputs

Table of contents: [PCollections](#pcollections-bounded-vs-unbounded) · [Windowing](#windowing) · [Watermarks](#watermarks) · [Triggers](#triggers) · [Accumulation modes](#accumulation-modes) · [State and timers](#state-and-timers) · [Side inputs](#side-inputs) · [Gotchas](#gotchas-that-actually-bite)

## PCollections: bounded vs unbounded

A `PCollection` is Beam's only data abstraction, and it comes in two flavors that share one API:

- **Bounded** — a fixed-size dataset (a GCS file glob, a Spanner table snapshot, a BigQuery query result). Batch pipelines are built from these.
- **Unbounded** — a dataset that never ends (a Pub/Sub subscription, a Kafka topic). Streaming pipelines are built from these.

The unifying idea: a bounded `PCollection` is just an unbounded one that happens to close — internally Beam windows it into a single `GlobalWindow` that fires exactly once when all data has arrived. This is why `Window.into()`, triggers, and accumulation modes are legal (if usually unnecessary) on batch pipelines, and why the same `DoFn`, `Combine`, and I/O connector code frequently runs unmodified on both a nightly batch job and its streaming equivalent — Google's own migration guidance for "batch and streaming with one codebase" leans on exactly this property.

Every element in a `PCollection` carries an implicit **timestamp**, assigned by the source (Pub/Sub uses publish time by default, unless you supply a custom timestamp attribute; Kafka uses the record's own timestamp) or explicitly via `WithTimestamps` / `beam.Map(...).with_timestamp_fn(...)`. Timestamps — not wall-clock arrival time — are what windowing groups on.

## Windowing

Windowing subdivides a `PCollection` (bounded or unbounded) into finite groups by event time so that aggregations (`GroupByKey`, `Combine.perKey`) on an otherwise-infinite stream can produce results. Four window functions ship in Beam:

| Window type | Shape | Java | Python |
|---|---|---|---|
| Fixed | Non-overlapping, equal size | `Window.into(FixedWindows.of(Duration.standardMinutes(5)))` | `beam.WindowInto(window.FixedWindows(5 * 60))` |
| Sliding | Overlapping, size + period | `Window.into(SlidingWindows.of(Duration.standardMinutes(10)).every(Duration.standardMinutes(5)))` | `beam.WindowInto(window.SlidingWindows(600, 300))` |
| Session | Gap-based, per-key | `Window.into(Sessions.withGapDuration(Duration.standardMinutes(5)))` | `beam.WindowInto(window.Sessions(5 * 60))` |
| Global | One window, all elements | `Window.into(new GlobalWindows())` | `beam.WindowInto(window.GlobalWindows())` |

Notes that matter in production:

- **Global window is the default** for every `PCollection`, bounded or not. An unbounded `PCollection` left in the global window can never fire a `GroupByKey`/`CoGroupByKey` unless you attach a non-default trigger — Beam raises `GroupByKey cannot be applied to non-bounded PCollection in the GlobalWindow without a trigger` at graph-construction time if you forget.
- **Sliding windows fan out writes.** A window `(size=10m, period=5m)` puts every element into 2 windows — plan sink write volume (and BigQuery Storage Write API stream count) accordingly.
- **Session windows are per-key**, not per-pipeline — the gap timer resets independently for every key, which is what makes them fit user-activity-session use cases.
- Window assignment happens with `Window.into(...)`; you can also set a default trigger and accumulation mode in the same call: `Window.into(FixedWindows.of(...)).triggering(...).withAllowedLateness(...).accumulatingFiredPanes()`.

## Watermarks

The watermark is Beam's estimate of event-time completeness: "no more elements with a timestamp earlier than T should show up." Sources estimate it differently —

- Pub/Sub tracks the oldest unacknowledged message's publish time (or custom timestamp attribute) to derive the watermark; a single stuck/unacked message holds the watermark back for the whole subscription.
- Kafka's watermark is heuristic, based on per-partition timestamp progression; a partition with no new data does not by itself advance the watermark unless you configure idle-partition handling.
- Bounded sources (files, tables) advance the watermark to infinity once the read completes.

The watermark is what makes triggers, timers, and windowing "close" — `AfterWatermark.pastEndOfWindow()` (the default trigger) fires precisely when the watermark passes a window's end. A watermark that never advances (a stalled source, a straggler partition, a slow downstream causing backpressure) is the #1 cause of a streaming job that shows growing **data freshness** with normal **system lag**, or vice versa — see `references/ops-autoscaling-reliability.md` for how to read those two metrics apart.

## Triggers

Triggers decide *when* a window emits results, independent of when the window's time range ends. The default trigger, `AfterWatermark.pastEndOfWindow()`, fires once, when the watermark passes the window end — simple, but means a 24-hour fixed window produces no output for 24 hours.

**Event-time trigger** (the default):
```java
.triggering(AfterWatermark.pastEndOfWindow())
```

**Processing-time trigger** — fire relative to wall-clock time since the first element in the pane, regardless of event time:
```java
.triggering(AfterProcessingTime.pastFirstElementInPane()
    .plusDelayOf(Duration.standardSeconds(10)))
```

**Count trigger** — fire once N elements have buffered in the pane:
```java
.triggering(AfterPane.elementCountAtLeast(100))
```

**Composite triggers** — the pattern used in almost every real pipeline: emit **early speculative** results while the window is still open, emit the authoritative result when the watermark passes, then keep emitting **late** results as long as `withAllowedLateness` permits:
```java
.triggering(
    AfterWatermark.pastEndOfWindow()
        .withEarlyFirings(AfterProcessingTime.pastFirstElementInPane()
            .plusDelayOf(Duration.standardMinutes(1)))
        .withLateFirings(AfterPane.elementCountAtLeast(1)))
.withAllowedLateness(Duration.standardDays(1))
```
`Repeatedly.forever(trigger)` wraps a trigger so it re-arms after each firing instead of firing once and going dormant — `withEarlyFirings`/`withLateFirings` already wrap the supplied trigger in `Repeatedly` for you.

Python mirrors this with `trigger=` on `WindowInto`:
```python
| beam.WindowInto(
    window.FixedWindows(300),
    trigger=trigger.AfterWatermark(
        early=trigger.AfterProcessingTime(60),
        late=trigger.AfterCount(1)),
    allowed_lateness=Duration(seconds=86400),
    accumulation_mode=trigger.AccumulationMode.ACCUMULATING)
```

**Allowed lateness** (`withAllowedLateness` / `allowed_lateness=`) is the grace period after the watermark passes a window's end during which Beam still keeps that window's state around and processes late-arriving elements against it. After allowed lateness expires the window's state is garbage-collected and later data for it is dropped. Default is zero — late data is dropped the instant the watermark passes, unless you explicitly widen the window.

## Accumulation modes

Controls what each *subsequent* firing of a multi-fire trigger contains:

- **Discarding** (`.discardingFiredPanes()` / `AccumulationMode.DISCARDING`) — each firing contains only the elements that arrived since the *previous* firing. Cheaper, but downstream consumers must sum/merge panes themselves.
- **Accumulating** (`.accumulatingFiredPanes()` / `AccumulationMode.ACCUMULATING`) — each firing contains *all* elements seen in the window so far, i.e. later firings supersede earlier ones outright. This is the natural fit for a sink like BigQuery where you want the latest firing's number to just be correct — no downstream summing.

Pick accumulating for "the last emitted number for this window is the truth" sinks (dashboards, BigQuery tables read by BI tools); pick discarding when downstream already aggregates deltas itself (e.g., you're re-publishing panes to another stream processor).

## State and timers

State and timers give a `DoFn` per-key, durable, fine-grained control that outlives a single element and survives worker restarts/rescheduling — used for custom joins, batching RPCs, deduplication windows, and rate limiting. **Both require a keyed `PCollection`** (i.e. you're operating on a `PCollection<KV<K, V>>`); state is scoped per-key-per-window and Beam rejects a stateful `DoFn` applied to an ungrouped `PCollection`.

### State API (Java)

```java
class BufferingDoFn extends DoFn<KV<String, Event>, KV<String, List<Event>>> {

  @StateId("buffer")
  private final StateSpec<BagState<Event>> bufferedEvents = StateSpecs.bag();

  @StateId("count")
  private final StateSpec<ValueState<Integer>> countState = StateSpecs.value();

  @TimerId("flush")
  private final TimerSpec flushTimer = TimerSpecs.timer(TimeDomain.PROCESSING_TIME);

  @ProcessElement
  public void process(
      @Element KV<String, Event> kv,
      @StateId("buffer") BagState<Event> buffer,
      @StateId("count") ValueState<Integer> count,
      @TimerId("flush") Timer flushTimer) {
    buffer.add(kv.getValue());
    int current = firstNonNull(count.read(), 0) + 1;
    count.write(current);
    // Arm (or re-arm) a processing-time timer 30s out — batches RPCs/writes.
    flushTimer.offset(Duration.standardSeconds(30)).setRelative();
  }

  @OnTimer("flush")
  public void onFlush(
      @StateId("buffer") BagState<Event> buffer,
      @StateId("count") ValueState<Integer> count,
      OutputReceiver<KV<String, List<Event>>> out,
      @Key String key) {
    out.output(KV.of(key, ImmutableList.copyOf(buffer.read())));
    buffer.clear();
    count.clear();
  }
}
```

Available state types: `ValueState<T>` (single value), `BagState<T>` (unordered append-only collection), `SetState<T>` (deduplicated), `MapState<K,V>` and `MultimapState<K,V>`, `CombiningState<InputT,AccumT,OutputT>` (state that folds through a `CombineFn` as you add to it — cheap running counts/sums), and `OrderedListState<T>` (timestamp-sorted, range-queryable — newer addition, useful for windowed replay buffers). **`MapState` and `SetState` are not supported on the Dataflow Portable Runner for Java streaming** as of this writing — verify against current Dataflow release notes before depending on them in a streaming job.

Timers come in two `TimeDomain`s: `EVENT_TIME` (fires when the watermark passes the set timestamp — use for "close this out once we're sure no more data is coming") and `PROCESSING_TIME` (fires on wall-clock — use for "flush every N seconds regardless of event time," as above). A timer with no upper bound that keeps re-arming itself (a "looping timer") is exactly what blocks a **drain** from ever completing — see the pitfalls list below and `references/ops-autoscaling-reliability.md`.

### State API (Python)

```python
from apache_beam.transforms.userstate import BagStateSpec, TimerSpec, on_timer
from apache_beam.transforms.timeutil import TimeDomain
from apache_beam.coders import PickleCoder

class BufferingDoFn(beam.DoFn):
  BUFFER = BagStateSpec('buffer', PickleCoder())
  FLUSH_TIMER = TimerSpec('flush', TimeDomain.WATERMARK)

  def process(self, element, buffer=beam.DoFn.StateParam(BUFFER),
              flush_timer=beam.DoFn.TimerParam(FLUSH_TIMER)):
    key, value = element
    buffer.add(value)
    flush_timer.set(...)

  @on_timer(FLUSH_TIMER)
  def flush(self, buffer=beam.DoFn.StateParam(BUFFER), key=beam.DoFn.KeyParam):
    items = list(buffer.read())
    buffer.clear()
    yield key, items
```

Garbage collection is your responsibility: state persists forever unless you `.clear()` it (typically in the `@OnTimer` handler) — an unbounded key space with state that's never cleared is a slow, silent memory/Streaming-Engine-storage leak.

## Side inputs

A side input is a second, already-computed `PCollection` made available to every element a `ParDo` processes — the standard way to do a "small-table join" (a lookup/config table broadcast to all workers) without a full `CoGroupByKey` shuffle.

**Java** — materialize a view, then read it inside the `DoFn`:
```java
PCollectionView<Map<String, String>> configView =
    configPCollection.apply(View.asMap());

mainPCollection.apply(ParDo.of(new DoFn<Input, Output>() {
  @ProcessElement
  public void process(ProcessContext c) {
    Map<String, String> config = c.sideInput(configView);
    // ...
  }
}).withSideInputs(configView));
```
View types: `View.asSingleton()` (exactly one element per window — throws if 0 or >1), `View.asList()`, `View.asIterable()` (does not require fitting fully in memory, unlike `asList`), `View.asMap()` / `View.asMultimap()` (from a `PCollection<KV<K,V>>`; `asMap` requires unique keys per window, `asMultimap` doesn't).

**Python:**
```python
from apache_beam import pvalue

result = main_pcoll | beam.Map(
    lambda elem, side: transform(elem, side),
    side=pvalue.AsDict(side_pcoll))
```
`pvalue.AsSingleton`, `AsList`, `AsIter`, `AsDict` mirror the Java view types.

**Windowing interaction**: a side input is looked up *per window of the main input* — if the side input and main input use different windowing, Beam matches by window, which for a side input in the global window (the common case for "static config broadcast to a streaming job") just means every main-input window sees the latest available value. A side input that updates continuously in a streaming pipeline (e.g., a slowly-changing dimension table re-read periodically) is a legitimate and common pattern — window the side input's source with a trigger that re-fires periodically.

## Gotchas that actually bite

- **`GroupByKey`/`CoGroupByKey` on an unbounded `PCollection` in the global window with no trigger** fails pipeline construction outright — attach a trigger or a non-global window first.
- **State and timers require a keyed `PCollection`.** If your `DoFn` only needs global (not per-key) state, key everything to a constant to force it through `GroupByKey`/a stateful `ParDo` — but recognize that concentrates all state on one key/worker and won't scale; usually a design smell.
- **Side inputs materialize fully per window for `asList`/`asMap`/`asSingleton`** — a multi-GB side input blows worker memory. Prefer `asIterable`/`asMultimap`, or restructure as a `CoGroupByKey` join if the side data is large or high-cardinality.
- **A looping processing-time timer with no exit condition never lets a job drain** — Dataflow explicitly documents that pipelines with such timers may never complete a drain. Design timers to eventually stop re-arming (e.g., stop once a completion condition is met) or plan to `cancel` instead.
- **Late data past `allowedLateness` is silently dropped**, not errored — if a downstream count looks short, check whether the watermark raced ahead of a slow-arriving partition/source past your lateness window.
- **`Combine.perKey` on a hot key** (one key receiving disproportionate volume) becomes a bottleneck since all its elements funnel through the same worker; use `Combine.perKey(...).withHotKeyFanout(n)` to pre-aggregate in parallel shards before the final per-key merge.
- Beam's programming guide and the state/timer/side-input APIs above are stable across the Java and Python SDKs conceptually, but exact class/method names and preview-vs-GA status shift release to release — cross-check `beam.apache.org/releases/javadoc/current/` (Java) or `beam.apache.org/releases/pydoc/current/` (Python) against your pinned SDK version before shipping.
