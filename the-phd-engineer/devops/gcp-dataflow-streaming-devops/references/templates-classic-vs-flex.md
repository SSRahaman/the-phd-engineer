# Dataflow templates — classic vs Flex, building, running, and Beam YAML

Table of contents: [Classic vs Flex](#classic-vs-flex) · [When to use which build path](#when-to-use-which-build-path) · [Building a Flex Template](#building-a-flex-template) · [metadata.json schema](#metadatajson-schema) · [Running a Flex Template](#running-a-flex-template) · [Running a classic template](#running-a-classic-template-legacy) · [Beam YAML](#beam-yaml-the-third-path) · [Private registries and distroless](#private-registries-and-distroless-images) · [Gotchas](#gotchas)

## Classic vs Flex

| | Classic template | Flex template (v2) |
|---|---|---|
| What's staged | A serialized JSON job graph | A Docker container image (in Artifact Registry) that *builds* the graph at launch time |
| Parameters | `ValueProvider<T>` wrapped around every runtime-configurable value, threaded through your pipeline code by hand | Ordinary parameters read at launch; the container can branch, validate, and construct dynamic transforms before the graph is submitted |
| Dependencies | Bundled into one staged jar/zip; limited to what the classic template packaging supports | Anything you can put in a Docker image — native libraries, custom base images, arbitrary Python wheels |
| Job graph | Static — fixed at template-creation time | Dynamic — the container can conditionally add/omit transforms based on parameter values |
| Repo location (DataflowTemplates) | `v1/` | `v2/` |
| Google's current guidance | Legacy; still shipped and supported for existing templates | **The recommended path for anything new** |

The mechanical reason Flex wins: classic templates need `ValueProvider` (and `NestedValueProvider` for derived values) wrapped around every value that isn't known until launch time, which is invasive and easy to get subtly wrong (a hardcoded value where a `ValueProvider` was needed silently bakes in a launch-time default). Flex templates just read parameters normally inside `main()`/the entry point before constructing the pipeline — no special API. The `GoogleCloudPlatform/DataflowTemplates` repo's `v1/` tree (classic) still holds a handful of templates (e.g., the Spanner-to-GCS batch exports below) that haven't been ported, but essentially all active development — the Pub/Sub-CDC and Kafka-to-BigQuery templates this skill anchors on — lives under `v2/` as Flex templates.

## When to use which build path

1. **A Google-provided template covers your exact movement + you only need to inject business logic** (parse a date, mask a field, flatten JSON) → use the Google template as-is and supply a JS/Python UDF (`references/udfs-and-transforms.md`). No build step at all — you're only pointing `--parameters` at your UDF's GCS path.
2. **You need a transform, source, or sink Google doesn't ship** → fork the template's Java/Python source in `DataflowTemplates`, or write a pipeline from scratch, and package it as your own Flex Template.
3. **You're moving data with well-known shapes and want zero code** → consider **Beam YAML** (below) before reaching for Java/Python — as of Beam 2.52+ it can express `ReadFromKafka` → transform → `WriteToBigQuery`-shaped pipelines declaratively, and `gcloud dataflow flex-template build` now accepts YAML as a first-class `--sdk-language`.
4. **You have an existing classic template and it still works** → leave it; there is no forced migration deadline as of this writing, but do not build *new* classic templates.

## Building a Flex Template

### 1. Artifact Registry + Docker auth (one-time per repo)

```bash
gcloud artifacts repositories create dataflow-templates \
  --repository-format=docker --location=us-central1

gcloud auth configure-docker us-central1-docker.pkg.dev
```

### 2. Build

`gcloud dataflow flex-template build` either (a) packages your local jar/py files/Go binary into a base image for you, or (b) points at an image you already built and pushed yourself. Verified against the installed SDK (`gcloud 575.0.0`) via `gcloud dataflow flex-template build --help`:

**Java:**
```bash
gcloud dataflow flex-template build gs://my-bucket/templates/my-pipeline.json \
  --sdk-language=JAVA \
  --image-gcr-path=us-central1-docker.pkg.dev/my-project/dataflow-templates/my-pipeline:latest \
  --flex-template-base-image=JAVA17 \
  --jar=target/my-pipeline-bundled.jar \
  --env=FLEX_TEMPLATE_JAVA_MAIN_CLASS=com.example.MyPipeline \
  --metadata-file=metadata.json
```
`--flex-template-base-image` accepts the labels `JAVA11`, `JAVA17`, `JAVA21`, `JAVA25`, `PYTHON3`, `GO` (plus `_DISTROLESS` variants of the Java/Go labels — see below), or a full `gcr.io/dataflow-templates-base/...` path if you need to pin an exact base image version.

**Python:**
```bash
gcloud dataflow flex-template build gs://my-bucket/templates/my-pipeline.json \
  --sdk-language=PYTHON \
  --image-gcr-path=us-central1-docker.pkg.dev/my-project/dataflow-templates/my-pipeline:latest \
  --flex-template-base-image=PYTHON3 \
  --py-path=. \
  --env=FLEX_TEMPLATE_PYTHON_PY_FILE=main.py \
  --env=FLEX_TEMPLATE_PYTHON_REQUIREMENTS_FILE=requirements.txt \
  --metadata-file=metadata.json
```

**Go:**
```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o my-pipeline .

gcloud dataflow flex-template build gs://my-bucket/templates/my-pipeline.json \
  --sdk-language=GO \
  --image-gcr-path=us-central1-docker.pkg.dev/my-project/dataflow-templates/my-pipeline:latest \
  --flex-template-base-image=GO \
  --go-binary-path=./my-pipeline \
  --env=FLEX_TEMPLATE_GO_BINARY=my-pipeline \
  --metadata-file=metadata.json
```

**Prebuilt image** (you already built and pushed the Docker image yourself, e.g. from a custom Dockerfile in CI):
```bash
gcloud dataflow flex-template build gs://my-bucket/templates/my-pipeline.json \
  --image=us-central1-docker.pkg.dev/my-project/dataflow-templates/my-pipeline:latest \
  --sdk-language=JAVA \
  --metadata-file=metadata.json
```

The command writes a small JSON *template spec* (container image path + merged metadata) to the `gs://` path you gave it — that spec file, not the image, is what `flex-template run` reads. Use `--print-only` to render the Dockerfile/build args without actually invoking Cloud Build, handy for debugging a failing build. `--gcs-log-dir` captures Cloud Build logs to GCS if the build fails and you need the full log. Building always goes through Cloud Build — grant the Cloud Build service account (or one you name with `--cloud-build-service-account`) the roles it needs to push to your Artifact Registry repo.

## metadata.json schema

Top-level fields:

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Display name |
| `description` | no | Short paragraph |
| `streaming` | no | `true` if this template supports streaming mode (default `false`) |
| `supportsAtLeastOnce` / `supportsExactlyOnce` | no | Advertise which Dataflow streaming-mode guarantees this template supports (`supportsExactlyOnce` defaults `true`) |
| `defaultStreamingMode` | no | `AT_LEAST_ONCE` or `EXACTLY_ONCE`, for templates supporting both |
| `parameters` | no | Array of parameter objects, below |

Each entry in `parameters`:

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Must match the key your code reads from `PipelineOptions`/args |
| `label` | yes | Human label shown in Console |
| `helpText` | yes | Description shown in Console |
| `isOptional` | no | Defaults `false` (required) |
| `regexes` | no | Array of POSIX-egrep patterns the Console UI validates the value against before launch |
| `paramType` | no | Drives which input widget the Console renders. Values include `TEXT`, `NUMBER`, `BOOLEAN`, `GCS_READ_BUCKET`, `GCS_WRITE_BUCKET`, `GCS_READ_FILE`, `GCS_WRITE_FILE`, `GCS_READ_FOLDER`, `GCS_WRITE_FOLDER`, `PUBSUB_TOPIC`, `PUBSUB_SUBSCRIPTION`, `JAVASCRIPT_UDF_FILE`, `KAFKA_TOPIC`, `KAFKA_READ_TOPIC`, `KAFKA_WRITE_TOPIC`, `KMS_KEY_NAME`, `MACHINE_TYPE`, `SERVICE_ACCOUNT`, `WORKER_REGION`, `WORKER_ZONE` — verify the full current enum against `google.dataflow.v1beta3.ParameterType` before relying on a less-common value, it has grown over time. |

Full example (mirrors the shape Google's own Python Flex Template quickstart ships):
```json
{
  "name": "Streaming beam Python flex template",
  "description": "Reads from Pub/Sub, transforms, writes to BigQuery.",
  "streaming": true,
  "parameters": [
    {
      "name": "input_subscription",
      "label": "Input Pub/Sub subscription",
      "helpText": "Full subscription path to consume from.",
      "paramType": "PUBSUB_SUBSCRIPTION",
      "regexes": ["projects/[^/]+/subscriptions/[a-zA-Z][-_.~+%a-zA-Z0-9]{2,}"]
    },
    {
      "name": "output_table",
      "label": "BigQuery output table",
      "helpText": "project:dataset.table to write to.",
      "isOptional": false,
      "regexes": ["([^:]+:)?[^.]+[.].+"]
    },
    {
      "name": "javascriptTextTransformGcsPath",
      "label": "JavaScript UDF path",
      "helpText": "gs:// path to an optional UDF file.",
      "paramType": "JAVASCRIPT_UDF_FILE",
      "isOptional": true
    }
  ]
}
```
The contents of `metadata.json` are *merged into* the generated template spec — `name`/`description`/`parameters` from this file, plus the image location, become the single JSON object `flex-template run` reads.

## Running a Flex Template

Verified via `gcloud dataflow flex-template run --help` against the installed SDK:

```bash
gcloud dataflow flex-template run "kafka-to-bq-$(date +%Y%m%d-%H%M%S)" \
  --template-file-gcs-location=gs://my-bucket/templates/my-pipeline.json \
  --region=us-central1 \
  --parameters=input_subscription=projects/my-project/subscriptions/my-sub,output_table=my-project:dataset.table \
  --max-workers=20 \
  --num-workers=2 \
  --worker-machine-type=n2-standard-4 \
  --enable-streaming-engine \
  --service-account-email=dataflow-runner@my-project.iam.gserviceaccount.com \
  --network=my-vpc --subnetwork=regions/us-central1/subnetworks/my-subnet \
  --disable-public-ips \
  --additional-experiments=streaming_mode_at_least_once \
  --staging-location=gs://my-bucket/staging --temp-location=gs://my-bucket/temp
```
Full flag set as of the installed CLI: `--additional-experiments`, `--additional-pipeline-options` (an escape hatch for Beam pipeline options with no dedicated `gcloud` flag), `--additional-user-labels`, `--dataflow-kms-key`, `--disable-public-ips`, `--enable-streaming-engine`, `--flexrs-goal` (`COST_OPTIMIZED` or `SPEED_OPTIMIZED`, batch only — see `references/ops-autoscaling-reliability.md`), `--launcher-machine-type`, `--launcher-vm-timeout-secs`, `--max-workers`, `--network`, `--num-workers`, `--parameters`, `--region` (defaults `us-central1` if omitted — always set it explicitly), `--service-account-email`, `--staging-location`, `--subnetwork`, `--temp-location`, `--worker-machine-type`, `--worker-region`/`--worker-zone` (mutually exclusive with each other), and `--update`/`--transform-name-mappings` for in-place streaming updates (`references/ops-autoscaling-reliability.md`).

`--parameters` takes a comma-separated `key=value` list — if a value itself contains a comma, quote the whole flag value and escape carefully, or repeat `--parameters` (both `flex-template run` and classic `jobs run` accept either form, but comma-splitting inside one flag value is the classic footgun with GCS paths that legitimately contain commas).

## Running a classic template (legacy)

```bash
gcloud dataflow jobs run my-job \
  --gcs-location=gs://dataflow-templates-us-central1/latest/PubSub_to_BigQuery \
  --region=us-central1 \
  --parameters=inputTopic=projects/my-project/topics/my-topic,outputTableSpec=my-project:dataset.table \
  --staging-location=gs://my-bucket/staging
```
`--gcs-location` (not `--template-file-gcs-location`) is the tell that you're in classic-template land; Google-provided classic templates live under `gs://dataflow-templates-REGION/latest/TEMPLATE_NAME` or a specific version tag instead of `latest`. `--staging-location`/`tempLocation` are required for Google-provided templates specifically (they don't bundle a default).

## Beam YAML — the third path

Beam YAML (stable since roughly Beam 2.52, actively evolving) lets you describe a pipeline as a declarative transform graph with no Java/Python code at all, and Dataflow now treats it as a first-class Flex Template SDK language — the installed CLI's `flex-template build --sdk-language` accepts `JAVA`, `PYTHON`, `GO`, or **`YAML`**, with matching `--yaml-pipeline-path` (a local `.yaml` file) or `--yaml-image` (a prebuilt YAML template image) flags. A Kafka → BigQuery pipeline in YAML, from Apache Beam's own published example:
```yaml
pipeline:
  transforms:
    - type: ReadFromKafka
      name: ReadEvents
      config:
        topic: 'my-topic'
        format: JSON
        bootstrap_servers: 'broker1:9092,broker2:9092'
        schema: '{"type":"object","properties":{"id":{"type":"string"}}}'
    - type: WriteToBigQuery
      name: WriteEvents
      input: ReadEvents
      config:
        table: 'my-project.dataset.events'
        useAtLeastOnceSemantics: true
options:
  streaming: true
  dataflow_service_options: [streaming_mode_at_least_once]
```
Run it directly without building a template at all (`python -m apache_beam.yaml.main --yaml_pipeline_file=pipeline.yaml --runner=DataflowRunner ...`), or wrap it as a Flex Template with `--sdk-language=YAML` so non-engineers can launch it from the Console. Reach for YAML first for straight-line Kafka/Pub/Sub/BigQuery/GCS movement with light per-record mapping; drop to Java/Python once you need custom `DoFn` logic, stateful processing, or a connector YAML doesn't expose.

## Private registries and distroless images

For a private (non-Artifact-Registry) image registry, `flex-template build --image=...` accepts `--image-repository-username-secret-id` / `--image-repository-password-secret-id` (Secret Manager references) and `--image-repository-cert-path` (a GCS-hosted self-signed cert) instead of baking credentials into the build. The `_DISTROLESS` base image variants (`JAVA11_DISTROLESS`, `JAVA17_DISTROLESS`, ..., `GO_DISTROLESS`) drop the shell and package manager from the final image — smaller attack surface, but you lose the ability to `docker exec` into a running container for debugging, so reserve them for templates you've already fully debugged with the regular base image.

## Gotchas

- **`ValueProvider` leakage in classic templates**: any value read outside a `ValueProvider` wrapper is baked in at template-creation time, not launch time — the most common classic-template bug, and one entire reason to prefer Flex for anything new.
- **Forgetting `--region`** defaults you to `us-central1` silently — fine in a demo, a quiet correctness/latency bug in production if your data and downstream systems are elsewhere.
- **Launcher VM timeout** on very slow-starting containers (heavy dependency installs at launch) — raise `--launcher-vm-timeout-secs` rather than fighting the default.
- **`--update` on a Flex Template still runs the full compatibility check** described in `references/ops-autoscaling-reliability.md` — it is not exempt just because it's a container.
- **Comma-splitting inside `--parameters` values** breaks when a GCS path or JSON value legitimately contains a comma; escape or repeat the flag.
- **Classic templates cannot be switched between Runner v1/Portable Runner (v2) after the fact** — the runner is baked into the staged graph at template-creation time, unlike a Flex Template's container which reads pipeline options fresh on every launch.
