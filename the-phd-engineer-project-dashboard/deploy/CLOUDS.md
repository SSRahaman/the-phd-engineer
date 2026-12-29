# Choosing your cloud: Google Cloud, AWS or Utho

You make three choices, and each one is independent of the other two:

1. **Where the files live** (object storage): Google Cloud Storage, Amazon S3, or Utho object storage.
2. **Where the app runs without a server to look after** (serverless): Google Cloud Run or Amazon ECS Express Mode.
3. **Where the app runs on a server you rent**: a Compute Engine VM, an Amazon EC2 instance, or a Utho cloud server.

You pick 1, and then either 2 or 3. The database is no choice in these guides: **they use Firestore on
every host.** An app on AWS or Utho still talks to a Firestore database in a Google Cloud project,
so it needs Google credentials there ([section 2](#2-firestore-credentials-on-each-host)). The app itself can keep
its data in PostgreSQL or SQLite too (`PHD_DB_BACKEND`), and then needs none. Only the
[Mac mini kit](macmini/README.md) sets that up for you.

Checked on 2026-12-16. Every provider fact below comes from a page in [Sources](#sources), read
on that day. What could not be run from the build machine is listed in
[What was not run](#what-was-not-run): read it before you rely on a step.

## At a glance

| | Google Cloud | AWS | Utho |
|---|---|---|---|
| **Files** | Cloud Storage: `PHD_GCS_BUCKET` | Amazon S3: `PHD_S3_BUCKET`, `PHD_S3_REGION` | Utho object storage: `PHD_S3_BUCKET`, `PHD_S3_ENDPOINT` |
| **Serverless** | Cloud Run: [`deploy.sh`](deploy.sh), one command | ECS Express Mode: [the steps below](#amazon-ecs-express-mode), run by you | none found on Utho's pages: use a server |
| **A server** | Compute Engine VM | EC2 instance | Utho cloud server |
| **Database** | Firestore | Firestore (in a Google Cloud project) | Firestore (in a Google Cloud project) |

All three servers use the same kit: [`server/`](server/).

### What is built, and what you do yourself

| Part | State |
|---|---|
| Files in Cloud Storage, in S3, or in a service that speaks S3's protocol | **Built and tested** (`src/lib/store/`). The S3 half is tested against a stand-in S3 server, not a real bucket |
| The app's own check of its bucket, whichever kind | **Built**: Settings → Cloud, and `POST /api/cron/setup` |
| Cloud Run | **Built**: [`deploy.sh`](deploy.sh) creates everything ([README.md](README.md)) |
| Cloud Run with the files in Utho object storage or Amazon S3 | **Built**: the same script with `--objects s3` ([GOOGLE-UTHO.md](GOOGLE-UTHO.md)). Tested against a stand-in `gcloud`, not a real project |
| An S3 bucket's privacy | **Built**: the app asks its bucket for a file, a listing and a write with no key, and fails its self-check if one is answered (Settings → Cloud, "File privacy") |
| A server on any of the three clouds | **Kit built**: [`server/compose.yaml`](server/compose.yaml). Docker Compose accepts the file; it has not been started on a real server |
| ECS Express Mode | **Steps only**: commands from Amazon's pages, for you to run. No script |
| Bucket settings on S3 (CORS, clean-up rules) | **Steps only**: the JSON is below, you apply it |
| AWS credentials without an access key (an ECS task role, an EC2 instance role) | **Not built**: the S3 driver reads an access key from the environment |
| A database other than Firestore | **Built in the app**: SQLite and PostgreSQL (`PHD_DB_BACKEND`), and [the Mac mini kit](macmini/README.md) uses them. The script for Cloud Run and the server kit use Firestore |

---

## 1. Files: choose a bucket

### How the app chooses

| You set | The app uses |
|---|---|
| `PHD_GCS_BUCKET` | Google Cloud Storage |
| `PHD_S3_BUCKET` | the S3 protocol: Amazon S3, or with `PHD_S3_ENDPOINT` another service such as Utho object storage |
| both | nothing, until you say which with `PHD_OBJECTS_BACKEND=gcs` or `PHD_OBJECTS_BACKEND=s3`. The app refuses to guess where your files are |

The bucket is always **private**. Nobody downloads from it directly: the app reads and writes
with its own credentials, and for a big skill file it signs one address, for one file of one
exact size, that stops working after half an hour.

### Google Cloud Storage

[`deploy.sh`](deploy.sh) creates the bucket, keeps it private, and gives the app's service
account access to that one bucket. [README.md](README.md) has the details. Nothing to do by hand.

### Amazon S3

1. **Create a bucket** in the region you want. Leave it private.
2. **Create an access key** for an IAM user that holds only this policy. These five permissions
   are exactly what the code asks for (`src/lib/store/s3Objects.ts`):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
         "Resource": "arn:aws:s3:::YOUR_BUCKET/*"
       },
       {
         "Effect": "Allow",
         "Action": ["s3:ListBucket"],
         "Resource": "arn:aws:s3:::YOUR_BUCKET"
       }
     ]
   }
   ```

   Without `s3:ListBucket`, S3 answers "forbidden" instead of "not found" for a file that does
   not exist, and the app cannot tell the two apart.

3. **Give the app these settings** (in `phd.env` on a server, or the container's environment on ECS):

   | Setting | Value |
   |---|---|
   | `PHD_S3_BUCKET` | the bucket's name |
   | `PHD_S3_REGION` | its region, for example `ap-south-1` |
   | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | the access key. The app reads them at each request and never stores them |
   | `PHD_S3_PREFIX` | optional: a folder inside the bucket, when the bucket is shared with something else |

4. **Optional: let a browser send big files straight to the bucket.** Without this rule
   everything still works: the dashboard notices the refusal and sends the file through the app in
   parts, which is slower. Save as `cors.json`, with your dashboard's address:

   ```json
   {
     "CORSRules": [
       {
         "ID": "phd-dashboard-uploads",
         "AllowedOrigins": ["https://YOUR_DOMAIN"],
         "AllowedMethods": ["PUT", "GET"],
         "AllowedHeaders": ["content-type"],
         "MaxAgeSeconds": 3600
       }
     ]
   }
   ```

   ```bash
   aws s3api put-bucket-cors --bucket YOUR_BUCKET --cors-configuration file://cors.json
   ```

   **This replaces the CORS rules the bucket already has.** If it has some, add this rule to
   them and send the whole list. The rule does not open the bucket: it only tells a browser which
   page may try. The bucket still refuses every upload that is not to an address the app signed.

5. **Recommended: clean-up rules.** Save as `lifecycle.json`:

   ```json
   {
     "Rules": [
       {
         "ID": "phd-abort-unfinished-uploads",
         "Status": "Enabled",
         "Filter": { "Prefix": "" },
         "AbortIncompleteMultipartUpload": { "DaysAfterInitiation": 1 }
       },
       {
         "ID": "phd-expire-staging",
         "Status": "Enabled",
         "Filter": { "Prefix": "skills/staging/" },
         "Expiration": { "Days": 1 }
       },
       {
         "ID": "phd-expire-sweep-markers",
         "Status": "Enabled",
         "Filter": { "Prefix": ".sweeps/" },
         "Expiration": { "Days": 1 }
       }
     ]
   }
   ```

   ```bash
   aws s3api put-bucket-lifecycle-configuration --bucket YOUR_BUCKET --lifecycle-configuration file://lifecycle.json
   aws s3api get-bucket-lifecycle --bucket YOUR_BUCKET
   ```

   - **This replaces every lifecycle rule the bucket already has.** Amazon's page says so in
     those words. If the bucket has rules, add these three to them and send the whole list.
   - **Never widen the two `Expiration` rules.** With an empty prefix they would delete every
     file the app keeps. The first rule's empty prefix is safe: it only cancels uploads nobody
     finished, and never deletes a stored file.
   - With `PHD_S3_PREFIX=team-a` the two folders are `team-a/skills/staging/` and `team-a/.sweeps/`.
   - What they clear: an upload lives for an hour at most, so a day-old part or a day-old file
     in `skills/staging/` belongs to nobody. `.sweeps/` holds small markers the app writes while
     its clean-up deletes a file (the next heading); a crash can leave one behind.

6. **Check it.** Signed in as the owner, open **Settings → Cloud**. The app writes, reads and
   deletes a file in the bucket and says what failed and how to fix it. Or, from any machine:

   ```bash
   curl -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://YOUR_DOMAIN/api/cron/setup
   ```

   `"ok": true` in the answer means the app reached its database and its bucket.

### Utho object storage

Utho's object storage speaks S3's protocol (its product page lists S3, Swift and NFS), so it uses
the same driver as Amazon S3 with one more setting.

1. In Utho's panel: create a bucket, generate an access key, and link the key to the bucket.
   Keep the bucket's access **Private** (Utho's choices are Private, Public and Upload).
2. Settings:

   | Setting | Value |
   |---|---|
   | `PHD_S3_BUCKET` | the bucket's name |
   | `PHD_S3_ENDPOINT` | the storage's address with `https://` and no path. Utho's own pages show the host `innoida.utho.io`. If your bucket is elsewhere, use the host your panel shows |
   | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | the access key from the panel |
   | `PHD_S3_REGION` | leave unset. With an endpoint it defaults to `us-east-1`, which is only a name the signature carries |
   | `PHD_S3_ADDRESSING` | leave unset first (`path`: the bucket's name goes in the path). If Utho refuses that form, set `virtual`: the name then goes in front of the host, the form Utho's own `s3cmd` example uses |

3. Check it the same way: **Settings → Cloud**. The line **File privacy** must be green: the app
   asks the bucket for a file, a listing and a write with no key at all, and all three must be
   refused. If it is red, set the bucket's access to Private. If it is yellow, the storage gave no
   clear answer, for example because it was busy: open the page again before you store files. If it is
   not in the list, the last line, **Not checked**, names it: press **Create folders** further down.
   The app asks at the top level of the bucket, so a rule that opens only one folder is not seen.

**On Cloud Run** none of this is set by hand: `./deploy/deploy.sh --objects s3 --s3-bucket NAME
--s3-endpoint https://HOST` asks for the access key and writes the settings
([GOOGLE-UTHO.md](GOOGLE-UTHO.md)).

What the pages read do not say: whether Utho's storage accepts a CORS rule or a lifecycle rule.
Without CORS, big files go through the app in parts, by themselves. Without a lifecycle rule,
leftovers are cleared by the app's own daily clean-up and by the next writer.

### How a clean-up never deletes a file that is in use

Cloud Storage can delete "only if nothing changed since I looked". The S3 protocol has no such
delete, so on S3 the app does it with markers: before its clean-up deletes an old file it writes a
small marker under `.sweeps/`, looks at the file again, and only then deletes it. A writer that
touches a file in a swept folder checks for a fresh marker afterwards and, if the file is gone,
writes it again. `src/lib/store/README.md` and the comments in `s3Objects.ts` have the full rule.
You do not need to do anything for it.

---

## 2. Firestore credentials on each host

First create the database. On any machine with the `gcloud` CLI:

```bash
./deploy/deploy.sh provision --project YOUR_PROJECT --region YOUR_REGION
```

`provision` is steps 1 to 5 of the deploy, and no Cloud Run service: it turns on the APIs, creates
the Firestore database with its indexes, creates a (private, empty) Cloud Storage bucket, creates
the service account `phd-engineer@YOUR_PROJECT`, which may read and write that one database, and
puts three secrets in Secret Manager. Hosts outside Google Cloud make their own three secrets
(below) and may ignore the bucket and those.

The app finds Google credentials the way Google's libraries always do (Application Default
Credentials), in this order: the file `GOOGLE_APPLICATION_CREDENTIALS` names, then the file the
`gcloud` CLI leaves on a laptop, then the service account attached to the machine.

| Host | What to do |
|---|---|
| Cloud Run | nothing: `deploy.sh` attaches the service account |
| Compute Engine VM | attach the service account `phd-engineer@YOUR_PROJECT` to the VM when you create it. No file |
| EC2, ECS, Utho, anything else | put a credential file where the app can read it and name it in `GOOGLE_APPLICATION_CREDENTIALS`. Two kinds of file work: |

### Kind A: workload identity federation with AWS (no private key)

Google calls this "the preferred method" outside Google Cloud. The file holds no secret: it says
"prove who you are to AWS, and Google will accept that proof". You need an AWS identity for the
app (the IAM user whose access key the app already has, or an EC2 instance's role).

```bash
gcloud iam workload-identity-pools create POOL_ID --location="global"

gcloud iam workload-identity-pools providers create-aws PROVIDER_ID --location="global" \
  --workload-identity-pool="POOL_ID" --account-id="AWS_ACCOUNT_ID" \
  --attribute-mapping="google.subject=assertion.arn"

gcloud iam workload-identity-pools create-cred-config \
  projects/PROJECT_NUMBER/locations/global/workloadIdentityPools/POOL_ID/providers/PROVIDER_ID \
  --service-account=SERVICE_ACCOUNT_EMAIL --aws --enable-imdsv2 \
  --output-file=google-credentials.json
```

Between the second and the third command, allow that AWS identity to act as the service account
(the role `roles/iam.workloadIdentityUser` on the service account). The exact member string
depends on whether the identity is an IAM user or a role: copy it from Google's page in
[Sources](#sources). The APIs to turn on first are IAM, Resource Manager, Service Account
Credentials and Security Token Service.

Where the library gets the AWS proof, measured on the build machine with the library version the
app ships (`google-auth-library` 11.4.0):

- With **no** AWS variables in the environment it asks the EC2 metadata server. That works on an
  EC2 instance with a role, and nowhere else.
- With `AWS_REGION`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` set it never asks the
  metadata server and goes straight to Google's token service. So on ECS, on Utho, or on any
  machine that is not EC2, set those three. They are the same variables the S3 driver reads.

### Kind B: a service-account key (the fallback)

For a host with no AWS identity at all, for example a Utho server that also keeps its files on
Utho. Google's page says keys "create a security risk and are not recommended", so use Kind A
when you can.

```bash
gcloud iam service-accounts keys create google-credentials.json \
  --iam-account=SERVICE_ACCOUNT_EMAIL
```

- You need the role `roles/iam.serviceAccountKeyAdmin`. An organization can forbid keys with the
  policy `iam.disableServiceAccountKeyCreation`; then only Kind A is open to you.
- The file **is** the secret. Keep it on the server only, readable by one user (step 6 of the
  server section). Never put it in an image, a repository, or a chat.
- To retire it: `gcloud iam service-accounts keys delete KEY_ID --iam-account=SERVICE_ACCOUNT_EMAIL`.

---

## 3. Serverless

### Google Cloud Run

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION
```

Everything is created, wired and checked by that one command. See [README.md](README.md).
It makes a Cloud Storage bucket. With `--objects s3` the files go to Utho object storage or Amazon S3
instead: [GOOGLE-UTHO.md](GOOGLE-UTHO.md).

### Amazon ECS Express Mode

Why this and not App Runner: Amazon closed App Runner to new customers and points them to ECS
Express Mode. You give it a container image and it creates the load balancer, the HTTPS address
and the scaling.

Not run from the build machine. The commands are Amazon's; the values are this app's.

1. **Build the image and push it to Amazon ECR.** In `the-phd-engineer-project-dashboard/`:

   ```bash
   docker build -t phd-engineer .
   aws ecr create-repository --repository-name phd-engineer
   aws ecr get-login-password --region REGION | docker login --username AWS --password-stdin AWS_ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com
   ```

2. **Add the Google credential file to the image** ([Kind A](#kind-a-workload-identity-federation-with-aws-no-private-key)
   only). Express Mode hands a container environment variables and secrets, not files, so the
   file rides in a second, tiny image. Next to `google-credentials.json`, save as `Dockerfile.aws`:

   ```dockerfile
   FROM phd-engineer
   COPY --chown=node:node google-credentials.json /app/google-credentials.json
   ENV GOOGLE_APPLICATION_CREDENTIALS=/app/google-credentials.json
   ```

   ```bash
   docker build -f Dockerfile.aws -t AWS_ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/phd-engineer:1 .
   docker push AWS_ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/phd-engineer:1
   ```

   > **RESTRICTION:** only a federation file may go into an image, because it holds no secret.
   > Never copy a service-account key (Kind B) into an image: everyone who can pull the image
   > would hold the key.

3. **The two roles Express Mode needs**, with Amazon's own names: `ecsTaskExecutionRole` (policy
   `AmazonECSTaskExecutionRolePolicy`) pulls the image, writes logs and reads the secrets;
   `ecsInfrastructureRoleForExpressServices` (policy
   `AmazonECSInfrastructureRoleforExpressGatewayServices`) creates the load balancer and the rest.

4. **Store the secrets** in AWS Secrets Manager, one each: `PHD_SECRET`, `PHD_SETUP_CODE`,
   `PHD_CRON_SECRET` (make each with `openssl rand -hex 32`), and the access key's two halves.
   The execution role must be allowed to read them.

5. **Describe the container.** Save as `primary-container.json`:

   ```json
   {
     "image": "AWS_ACCOUNT_ID.dkr.ecr.REGION.amazonaws.com/phd-engineer:1",
     "containerPort": 8080,
     "environment": [
       { "name": "PHD_MODE", "value": "hosted" },
       { "name": "PHD_PUBLIC_URL", "value": "https://phd-engineer.ecs.REGION.on.aws" },
       { "name": "PHD_GCP_PROJECT", "value": "YOUR_GOOGLE_PROJECT" },
       { "name": "PHD_S3_BUCKET", "value": "YOUR_BUCKET" },
       { "name": "PHD_S3_REGION", "value": "REGION" },
       { "name": "AWS_REGION", "value": "REGION" }
     ],
     "secrets": [
       { "name": "PHD_SECRET", "valueFrom": "ARN_OF_THE_SECRET" },
       { "name": "PHD_SETUP_CODE", "valueFrom": "ARN_OF_THE_SECRET" },
       { "name": "PHD_CRON_SECRET", "valueFrom": "ARN_OF_THE_SECRET" },
       { "name": "AWS_ACCESS_KEY_ID", "valueFrom": "ARN_OF_THE_SECRET" },
       { "name": "AWS_SECRET_ACCESS_KEY", "valueFrom": "ARN_OF_THE_SECRET" }
     ]
   }
   ```

   The port is `8080` because the image listens there (Express Mode's default is 80).

6. **Create the service:**

   ```bash
   aws ecs create-express-gateway-service \
     --service-name phd-engineer \
     --primary-container file://primary-container.json \
     --execution-role-arn arn:aws:iam::AWS_ACCOUNT_ID:role/ecsTaskExecutionRole \
     --infrastructure-role-arn arn:aws:iam::AWS_ACCOUNT_ID:role/ecsInfrastructureRoleForExpressServices \
     --health-check-path /api/health \
     --cpu 512 --memory 1024 \
     --monitor-resources
   ```

   - `--health-check-path /api/health` matters: the default is `/ping`, which this app does not
     answer, so the service would never become healthy. `/api/health` needs no sign-in and
     answers 200 only when the app reaches its database.
   - 1024 MB mirrors the 1 GiB the Cloud Run deploy uses.
   - The service is ready when its status is ACTIVE. Amazon gives the address the form
     `SERVICE_NAME.ecs.REGION.on.aws`, which is why step 5 could write `PHD_PUBLIC_URL` in
     advance. Compare it with the `endpoint` the service reports, and correct it if they differ.

7. **First run.** Run the check from step 6 of the S3 section, open the address, enter the setup
   code, choose your email and password.

8. **The daily clean-up.** Something must send this once a day:

   ```bash
   curl -fsS -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://YOUR_ADDRESS/api/cron/housekeeping
   ```

   A cron line on any machine that is always on will do. **Do not use an EventBridge API
   destination for it:** Amazon's page says those give up after 5 seconds and then retry, and a
   clean-up can take longer. A scheduled task inside AWS for this call is not built.
   **Settings → Cloud** says under **Daily clean-up** when it last ran, and warns when two nights
   passed without it.

Amazon's page does not say whether an Express Mode service can scale to zero. Assume one task
is always running, and always billed.

### Utho

No serverless container product was found on Utho's pages (its product list, its cloud-hosting
page, and a search of its site): Utho offers cloud servers and managed Kubernetes. Use a
[cloud server](#4-a-server). This repository has no Kubernetes files.

---

## 4. A server

The same kit runs on a Compute Engine VM, an EC2 instance and a Utho cloud server:
[`server/compose.yaml`](server/compose.yaml) starts the app and, in front of it,
[Caddy](server/caddy/Caddyfile), which gets an HTTPS certificate for your name and renews it.

1. **Create the server** with Ubuntu 24.04 LTS (Docker's page lists 22.04, 24.04, 26.04 and
   26.10 as supported). 1 GB of memory is the least to try, as on Cloud Run; building the image on
   the server itself needs more for a few minutes. Open ports **80 and 443** to the internet and
   **22 to your own address only**.

   | Cloud | Where |
   |---|---|
   | Compute Engine | Create an instance → OS and Storage → Change → Ubuntu → Ubuntu 24.04 LTS. Under Firewall, select Allow HTTP traffic, and the HTTPS box beside it (Google's quick-start names only the first). Attach the service account `phd-engineer@YOUR_PROJECT`. Connect with the SSH button |
   | EC2 | Launch instance → pick Ubuntu → an instance type → a key pair → Network settings. Amazon's own warning: SSH from `0.0.0.0/0` is "unsafe for production environments", so allow SSH from your address only, and add inbound rules for HTTP and HTTPS. Connect with the command the Connect button shows |
   | Utho | Deploy New → an Ubuntu image → an SSH key (not a password) → a firewall with the three ports above |

2. **Point your name at it.** Create the DNS record for your host name with the server's public
   address. Caddy cannot get a certificate until the name reaches the server on ports 80 and 443.

3. **Install Docker** (Docker's own steps for Ubuntu):

   ```bash
   sudo apt update
   sudo apt install ca-certificates curl
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   sudo tee /etc/apt/sources.list.d/docker.sources <<EOF
   Types: deb
   URIs: https://download.docker.com/linux/ubuntu
   Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
   Components: stable
   Architectures: $(dpkg --print-architecture)
   Signed-By: /etc/apt/keyrings/docker.asc
   EOF
   sudo apt update
   sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo docker run hello-world
   ```

4. **Get the code:**

   ```bash
   git clone https://github.com/SSRahaman/the-phd-engineer
   cd the-phd-engineer/the-phd-engineer-project-dashboard/deploy/server
   ```

5. **Fill in the settings:**

   ```bash
   cp phd.env.example phd.env
   chmod 600 phd.env
   nano phd.env
   ```

   `PHD_DOMAIN` is your host name without `https://`. Make the three secrets with
   `openssl rand -hex 32`, one each. Set `PHD_GCP_PROJECT`, and the lines of the one bucket you
   chose in [section 1](#1-files-choose-a-bucket). Keep values plain: no spaces, no quotes, no `$`.

6. **Off Google Cloud only: the Google credential file** from [section 2](#2-firestore-credentials-on-each-host).
   The app's container runs as the image's `node` user (number 1000), so that user must be able
   to read the file and nobody else should:

   ```bash
   mkdir -p secrets
   mv ~/google-credentials.json secrets/google-credentials.json
   sudo chown 1000:1000 secrets/google-credentials.json
   sudo chmod 400 secrets/google-credentials.json
   ```

   Then remove the `#` in front of `GOOGLE_APPLICATION_CREDENTIALS` in `phd.env`. On a Compute
   Engine VM skip this step.

7. **Start it:**

   ```bash
   sudo docker compose --env-file phd.env up -d --build
   sudo docker compose --env-file phd.env ps
   ```

   The first start builds the image, which takes a few minutes. `ps` should show the app as
   `healthy` after about half a minute.

8. **First run.** Ask the app to check itself and create its folders in the bucket:

   ```bash
   . ./phd.env && curl -X POST -H "Authorization: Bearer $PHD_CRON_SECRET" "https://$PHD_DOMAIN/api/cron/setup"
   ```

   `"ok": true` means it reached its database and its bucket. Otherwise the answer names what
   failed and how to fix it. Then open `https://YOUR_DOMAIN`, enter the setup code from
   `phd.env`, and choose your email and password: you are the owner.

9. **The daily clean-up.** `sudo crontab -e`, and add one line (with the real folder):

   ```
   17 3 * * * . /home/ubuntu/the-phd-engineer/the-phd-engineer-project-dashboard/deploy/server/phd.env && curl -fsS -X POST -H "Authorization: Bearer $PHD_CRON_SECRET" "https://$PHD_DOMAIN/api/cron/housekeeping" >/dev/null
   ```

   It clears old unused pasted files, expired bin entries and unfinished skill uploads, as the
   Cloud Scheduler job does on Cloud Run. **Settings → Cloud** says under **Daily clean-up** when it
   last ran, and warns when two nights passed without it. To start it by hand, open a shell of root
   (`sudo -i`) and run the line from the first dot on. It is silent when it works. Error 401 means
   that the secret is not the dashboard's `PHD_CRON_SECRET`. Error 500 means that a part of the
   clean-up failed: **Settings → Cloud** says which.

10. **Updating:**

    ```bash
    cd the-phd-engineer && git pull
    cd the-phd-engineer-project-dashboard/deploy/server
    sudo docker compose --env-file phd.env up -d --build
    ```

Three things to know:

- **The firewall on the server does not hide a published port.** Docker's page warns that ports
  a container publishes "bypass your firewall rules" (ufw, firewalld). That is why the kit
  publishes only Caddy's 80 and 443 and never the app's 8080. Keep your cloud's own firewall (the
  security group, the VPC firewall, Utho's firewall) as the one that decides.
- **Caddy's `/data` volume holds the certificate and its private key.** `docker compose down`
  keeps it. `docker compose down -v` deletes it, and Caddy then asks for a new certificate.
- **Back up `phd.env`.** `PHD_SECRET` encrypts the vault. Lose it and what the vault holds cannot
  be read again.

---

## After any deploy

| Check | How | Good answer |
|---|---|---|
| The app is up and reaches its database | open `https://YOUR_ADDRESS/api/health` | `"ok": true` |
| Database, bucket, folders, indexes, signing | **Settings → Cloud**, or `POST /api/cron/setup` with the cron secret | every line fine. With a Google bucket on a server outside Google Cloud, **Big files** may say that files pass through the app in parts. That is normal there |
| It is the right database, with the right files | open a project, the **Bin**, and a picture under **Files**. Do this on the same day: the next clean-up deletes for good what this database does not know | everything is there |
| The daily clean-up is started every day | two days later: **Settings → Cloud**, **Daily clean-up** | the last run was at the time of your timetable, for example "7 hours ago". "Yesterday", "2 days ago" or "It has stopped" means that nothing starts it. Then make the timetable's own call by hand: a 401 means that the secret differs from `PHD_CRON_SECRET`, a 500 that a part of the clean-up failed |

Every setting the app reads is in [`docs/cloud-contract.md`](../docs/cloud-contract.md).

## What was not run

Nothing in this guide could be run against a real AWS account, a real Utho account, or a real
server from the build machine. Precisely:

- **Amazon S3 and Utho object storage:** the S3 driver's tests (the storage suite every driver
  shares, and a file of its own) run against a stand-in S3 server written for those tests, which
  checks every signature. No request has gone to a real S3 bucket or to Utho. Path-form addresses on
  Utho, and whether Utho accepts CORS and lifecycle rules, are unknown.
- **The S3 policy, CORS and lifecycle JSON:** written from Amazon's pages and from what the code
  asks for. A test checks that each block is valid JSON and names what the code needs. None was
  applied to a bucket.
- **ECS Express Mode:** no service was created. The address form, the roles' names and the
  command's options are from Amazon's pages.
- **The server kit:** `docker compose config` accepts `compose.yaml` and stops with a clear
  message when `PHD_DOMAIN` is missing. The containers were never started: there is no Docker
  daemon on the build machine. So the health check, Caddy's certificate, live updates through
  Caddy, and reading the credential file as user 1000 are untested.
- **Federation:** the library was run only as far as the measurement in section 2, with a
  made-up pool, which Google's token service refused as expected. No real pool was created.
- **The Cloud Storage driver** itself is tested against Google's emulator when one is
  installed; it is not installed on the build machine.

If a step fails for you, the app's own message is the best lead: Settings → Cloud names the
setting to fix.

## Sources

Google Cloud
- https://docs.cloud.google.com/docs/authentication/application-default-credentials
- https://docs.cloud.google.com/firestore/native/docs/authentication
- https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-other-clouds
- https://docs.cloud.google.com/iam/docs/keys-create-delete
- https://docs.cloud.google.com/compute/docs/create-linux-vm-instance

AWS
- https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-getting-started.html
- https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_CreateExpressGatewayService.html
- https://docs.aws.amazon.com/AmazonECS/latest/developerguide/security-iam-roles.html
- https://docs.aws.amazon.com/AmazonECR/latest/userguide/docker-push-ecr-image.html
- https://docs.aws.amazon.com/cli/latest/reference/ecr/create-repository.html
- https://docs.aws.amazon.com/cli/latest/reference/s3api/put-bucket-cors.html
- https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpu-abort-incomplete-mpu-lifecycle-config.html
- https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutBucketLifecycleConfiguration.html
- https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/EC2_GetStarted.html
- https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-api-destinations.html

Utho
- https://utho.com/object-storage
- https://utho.com/docs/kubernetes/kubernetes-with-s3cmd
- https://utho.com/docs/products/storage/object-storage/how-tos/update-storage-access/
- https://utho.com/blog/migrate-data-from-aws-s3-object-storage-to-utho-object-storage/
- https://utho.com/docs/products/
- https://utho.com/docs/products/compute/cloud/how-tos/deploy-cloud-instance/
- https://utho.com/cloud-hosting-provider

Docker and Caddy
- https://docs.docker.com/engine/install/ubuntu/
- https://hub.docker.com/_/caddy
- https://caddyserver.com/docs/quick-starts/reverse-proxy
- https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
- https://caddyserver.com/docs/caddyfile/concepts
