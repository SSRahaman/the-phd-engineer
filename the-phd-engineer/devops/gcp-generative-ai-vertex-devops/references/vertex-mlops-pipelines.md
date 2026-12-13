# Vertex AI MLOps — KFP v2 pipelines, CI/CD, registry, monitoring, Feature Store, Ray

Deep dive for `references/vertex-mlops-pipelines.md`. This is the layer that
turns a notebook (SFT job, RAG corpus build, custom training run) into
something a second engineer can review, re-run, schedule, and roll back —
the MLOps side of Vertex AI, which mostly kept the "Vertex AI" name even
where the GenAI surface rebranded to Gemini Enterprise Agent Platform.

## Table of contents

1. [KFP v2 fundamentals](#kfp-v2-fundamentals)
2. [Google Cloud Pipeline Components](#google-cloud-pipeline-components)
3. [Cloud Build + Terraform CI/CD](#cloud-build--terraform-cicd)
4. [Model Registry](#model-registry)
5. [Model Monitoring](#model-monitoring)
6. [Feature Store](#feature-store)
7. [Batch vs. online prediction](#batch-vs-online-prediction)
8. [Ray on Vertex AI](#ray-on-vertex-ai)
9. [Doc index](#doc-index)

## KFP v2 fundamentals

Vertex AI Pipelines is a **serverless KFP-conformant orchestrator** — you
author with the open-source Kubeflow Pipelines SDK, compile to a portable
JSON/YAML pipeline spec, and submit that spec to Vertex to run without
managing a Kubernetes cluster yourself. Current SDK: **`kfp` 2.17.0**
(2026-07-09) — v2 is the only supported authoring model now:

```bash
pip install --upgrade kfp google-cloud-aiplatform
```

**KFP v1 patterns are gone** — `create_component_from_func`,
`func_to_container_op`, and `AIPlatformClient` all raise `ImportError` on a
v2 install. Author components with `@dsl.component` and submit with the
Vertex AI SDK's `PipelineJob`, not the old `AIPlatformClient`.

```python
from kfp import dsl, compiler

@dsl.component(base_image="python:3.11", packages_to_install=["pandas", "scikit-learn"])
def train_model(train_data: dsl.Input[dsl.Dataset], model: dsl.Output[dsl.Model], n_estimators: int = 100):
    import pandas as pd
    from sklearn.ensemble import RandomForestRegressor
    import pickle

    df = pd.read_csv(train_data.path)
    X, y = df.drop(columns=["fare_total"]), df["fare_total"]
    clf = RandomForestRegressor(n_estimators=n_estimators).fit(X, y)
    with open(model.path, "wb") as f:
        pickle.dump(clf, f)

@dsl.pipeline(name="taxi-fare-training", pipeline_root="gs://my-bucket/pipeline-root")
def training_pipeline(n_estimators: int = 100):
    train_model(train_data=..., n_estimators=n_estimators)

compiler.Compiler().compile(training_pipeline, "training_pipeline.json")
```

Submit and run:

```python
from google.cloud import aiplatform

aiplatform.init(project=PROJECT_ID, location="us-central1")
job = aiplatform.PipelineJob(
    display_name="taxi-fare-training-run",
    template_path="training_pipeline.json",
    parameter_values={"n_estimators": 200},
    enable_caching=True,   # skip re-running components whose inputs haven't changed
)
job.submit(service_account=PIPELINE_SA)
```

`enable_caching` is the single biggest cost/iteration-speed lever in
pipeline development — a re-run that changes only the last step reuses
cached outputs for everything upstream. Turn it off deliberately for
non-deterministic steps (anything touching live data, random seeds you
intend to vary) rather than leaving it on and being confused why a "fixed"
bug doesn't show up in the next run.

## Google Cloud Pipeline Components

`google-cloud-pipeline-components` (~2.22.0) ships **prebuilt, Google-owned
KFP components** that wrap common Vertex AI operations — you don't hand-roll
a component to launch a custom training job, deploy a model, or run batch
prediction:

```bash
pip install --upgrade google-cloud-pipeline-components
```

```python
from google_cloud_pipeline_components.v1.custom_job import CustomTrainingJobOp
from google_cloud_pipeline_components.v1.model import ModelUploadOp
from google_cloud_pipeline_components.v1.endpoint import EndpointCreateOp, ModelDeployOp

@dsl.pipeline(name="train-and-deploy")
def pipeline():
    train_op = CustomTrainingJobOp(project=PROJECT_ID, location="us-central1", ...)
    model_op = ModelUploadOp(project=PROJECT_ID, display_name="taxi-fare-model", artifact_uri=train_op.outputs["output_directory"], ...)
    endpoint_op = EndpointCreateOp(project=PROJECT_ID, display_name="taxi-fare-endpoint")
    ModelDeployOp(endpoint=endpoint_op.outputs["endpoint"], model=model_op.outputs["model"])
```

Prefer these over custom components for anything that's just "call a Vertex
AI API" (train, upload, deploy, batch predict, evaluate) — they're
maintained by Google, handle auth/retries correctly, and keep your pipeline
DAG legible. Reserve hand-written `@dsl.component`s for your actual
data/feature engineering and model logic.

## Cloud Build + Terraform CI/CD

The reference shape here is Google's own
`GoogleCloudPlatform/vertex-pipelines-end-to-end-samples` repo — XGBoost/
scikit-learn and TensorFlow training + batch-prediction pipelines against
the public **Chicago Taxi Trips dataset**, fully wired into CI/CD. Repo
layout:

```
pipelines/       # KFP pipeline definitions + custom components (per framework)
components/      # reusable KFP component implementations
terraform/       # modules/ + envs/{dev,test,prod}
cloudbuild/      # CI/CD trigger definitions
```

Five Cloud Build triggers, each a distinct job class — don't collapse these
into one trigger, the separation is what makes each stage independently
reviewable/revertible:

| Trigger | Runs on | Does |
|---|---|---|
| `pr-checks.yaml` | every PR | Lint, unit tests, and **pipeline compilation check** (catches a broken `@dsl.component` before merge) |
| `e2e-test.yaml` | PR (or merge, per config) | Actually runs the compiled pipeline end-to-end against a test project, staged to a commit-hash-namespaced GCS path so parallel PR runs don't collide |
| `release.yaml` | merge to main / git tag | Compiles pipelines and publishes the JSON spec to GCS namespaced by **git tag** — this is your immutable, deployable artifact |
| `terraform-plan.yaml` | PR touching `terraform/` | `terraform plan`, posts a diff summary for review — infra changes get the same PR-review treatment as code |
| `terraform-apply.yaml` | merge to main | Applies the reviewed Terraform plan |

Terraform provisions three things, each its own module under
`terraform/modules/`:

- **`vertex_deployment`** — core Vertex AI infra: service accounts, IAM
  bindings, the pipeline root GCS bucket.
- **`scheduled_pipelines`** — Cloud Scheduler jobs that trigger pipeline runs
  on a cron (retraining cadence, nightly batch scoring).
- **`cloudfunction`** — a Pub/Sub-triggered Cloud Function that actually
  submits the `PipelineJob` when a scheduled trigger (or an event) fires —
  Cloud Scheduler publishes to Pub/Sub, the function calls the Vertex AI
  SDK.

Why the indirection (Scheduler → Pub/Sub → Cloud Function → PipelineJob)
instead of Scheduler calling Vertex directly: it decouples "when to run"
from "how to run," gives you a retry-able, loggable point of control, and
lets the same Cloud Function be triggered by other events (e.g. a
data-landed notification) without duplicating scheduling logic.

Testing discipline worth copying: **unit tests for custom KFP components run
on every PR**; **full end-to-end pipeline runs happen on merge to main**, not
on every PR — e2e runs cost real compute and take real minutes, so gate them
to the point where you're fairly confident the change is correct.

## Model Registry

Every model version — whether from a pipeline's `ModelUploadOp`, a manual
`aiplatform.Model.upload()`, or an SFT job — lands in **Vertex AI Model
Registry**, which tracks versions, metadata, and deployment history so you
can compare versions, roll back, and audit which exact model version served
a given prediction. You pay only for storage plus whatever compute you
deploy/batch-predict with — registering a model version itself is not
billed as serving capacity.

```python
model = aiplatform.Model.upload(
    display_name="taxi-fare-model",
    artifact_uri="gs://my-bucket/model-artifacts/",
    serving_container_image_uri="us-docker.pkg.dev/vertex-ai/prediction/sklearn-cpu.1-6:latest",
    parent_model=existing_model.resource_name,  # register as a new VERSION of an existing model, not a new model
)
```

Passing `parent_model` is the detail that's easy to miss — omit it and every
retrain becomes a brand-new model entry instead of a new version of the
same lineage, which breaks version comparison and makes rollback manual.

## Model Monitoring

Detects **training/serving skew** (production input distribution has
drifted from what the model was trained on) and **prediction drift** (the
distribution of predictions themselves has shifted over time) for both
online endpoints and batch prediction jobs. There's a newer **Model
Monitoring v2** surface (visible in current `vertex-ai-samples` notebooks
under `notebooks/official/model_monitoring_v2/`) alongside the original —
check which your SDK version documents before copying an older tutorial
verbatim, the objects and config shape changed between them.

```python
from google.cloud.aiplatform import model_monitoring

monitoring_config = model_monitoring.ModelMonitoringConfig(
    objective_config=model_monitoring.ObjectiveConfig(
        skew_detection_config=model_monitoring.SkewDetectionConfig(
            data_source="gs://my-bucket/training-data.csv",
            skew_thresholds={"trip_distance": 0.3},
        ),
    ),
)
```

Wire monitoring alerts to a real on-call channel, not just a dashboard —
drift that nobody looks at until a quarterly review is drift that's already
been silently degrading predictions for months.

## Feature Store

A centralized, versioned feature repository with **online serving**
(low-latency single-entity lookups for real-time inference) and **offline
serving** (point-in-time-correct bulk retrieval for training-set
generation, avoiding train/serve skew from features computed differently in
two places). Ingests from BigQuery, Cloud Storage, or Dataflow streaming.

```python
from vertexai.resources.preview import FeatureOnlineStore, FeatureView

fos = FeatureOnlineStore.create_optimized_store("taxi-features-store")
fv = fos.create_feature_view(
    name="taxi-trip-features",
    source=FeatureView.BigQuerySource(uri=f"bq://{PROJECT_ID}.taxi.trip_features", entity_id_columns=["trip_id"]),
)

# Low-latency online read at inference time:
result = fv.read(key=["trip_id_12345"])
```

Feature Store is also a supported retrieval backend for **Vertex AI RAG
Engine** when your grounding data is structured/tabular rather than
document chunks — see `grounding-and-rag.md`.

## Batch vs. online prediction

**Online (endpoint) prediction** — persistent, low-latency, you pay for
provisioned nodes whether or not they're serving traffic:

```python
endpoint = aiplatform.Endpoint(endpoint_name)
prediction = endpoint.predict(instances=[{"trip_distance": 5.2, "hour": 14}])
```

**Batch prediction** — submit a job over a bulk input, no persistent
infrastructure, pay only for the compute actually used during the job:

```python
batch_job = model.batch_predict(
    job_display_name="taxi-fare-batch-scoring",
    gcs_source="gs://my-bucket/batch-input/*.jsonl",
    gcs_destination_prefix="gs://my-bucket/batch-output/",
    instances_format="jsonl",
    predictions_format="jsonl",
    machine_type="n1-standard-4",
    starting_replica_count=2,
    sync=False,
)
```

Supported `instances_format`/`predictions_format` values: `jsonl`, `csv`,
`bigquery`, `tf-record`, `tf-record-gzip`, `file-list`. Poll
`batch_job.state == aiplatform.gapic.JobState.JOB_STATE_SUCCEEDED` rather
than assuming synchronous completion when `sync=False`.

**GenAI batch (Gemini itself, not a custom model)** goes through the
`google-genai` SDK's own batch surface, at a flat **50% discount** vs
on-demand — the right home for nightly extraction/classification/
summarization workloads over a Gemini model:

```python
batch_job = client.batches.create(
    model="gemini-3.5-flash",
    src="gs://my-bucket/batch-requests.jsonl",
    config=types.CreateBatchJobConfig(dest="gs://my-bucket/batch-output/"),
)
```

Batch turnaround is on the order of **24 hours** with no queuing surcharge —
route only genuinely asynchronous workloads through it; it is not a way to
get a discount on interactive/user-facing latency.

For sustained high-volume interactive traffic, look at **Provisioned
Throughput** instead — GSU-based dedicated capacity (as of this writing,
available for Gemini 3 models and the Nano Banana image models) that
prioritizes your requests ahead of on-demand traffic. Unused throughput does
not roll over month to month, so size it against sustained baseline load,
not peak.

## Ray on Vertex AI

Managed Ray clusters for distributed Python (large-scale data processing,
distributed training/hyperparameter search, custom RL loops) without
standing up your own Ray control plane:

```python
from vertex_ray import Resources
import ray
import vertex_ray

resource = vertex_ray.create_ray_cluster(
    head_node_type=Resources(machine_type="n1-standard-8"),
    worker_node_types=[Resources(machine_type="n1-standard-8", replica_count=4, autoscaling_spec=Resources.AutoscalingSpec(min_replica_count=1, max_replica_count=10))],
    cluster_name="my-ray-cluster",
)
ray.init(address=f"vertex_ray://{resource.dashboard_address}")
```

Scale limits: up to **2,000 nodes total** per cluster, **1,000 nodes per
worker pool**, no hard cap on the number of worker pools (though many pools
hurts cluster performance in practice). Choose **autoscaling** for bursty
workloads and **manual** replica counts when you want predictable cost and
know your steady-state size.

**Operational discipline Google explicitly recommends:** delete and
recreate Ray clusters and persistent resources **at least every 30 days** to
pick up infrastructure updates — a long-lived cluster silently drifts onto
stale node images. Treat Ray clusters as disposable/re-creatable
infrastructure, not pets, and script the recreate rather than doing it
manually when someone remembers.

## Doc index

- `docs.cloud.google.com/vertex-ai/docs/pipelines/build-pipeline` — KFP v2 on
  Vertex Pipelines
- `github.com/GoogleCloudPlatform/vertex-pipelines-end-to-end-samples` —
  source-anchor repo for the Cloud Build + Terraform CI/CD shape in this file
- `github.com/GoogleCloudPlatform/vertex-ai-samples` — `notebooks/official/`
  (per-service samples: automl, custom training, model_monitoring,
  model_monitoring_v2, ray_on_vertex_ai, prediction, pipelines) and
  `notebooks/community/model_garden`
- `google-cloud-pipeline-components.readthedocs.io` — prebuilt component
  reference
- `docs.cloud.google.com/vertex-ai/docs/open-source/ray-on-vertex-ai/overview`
- `docs.cloud.google.com/vertex-ai/generative-ai/docs/provisioned-throughput/use-provisioned-throughput`
