import "server-only";

/*
  The settings this dashboard was started with (environment variables), and which of them the credentials
  file takes along (#card1352): the ones that connect it to another service. `in` says what each is for, and
  the file repeats it beside the value.

  >>> RULE: a variable that the app begins to read gets its line here in the same change
  (test/backupPlan.test.ts). A sign-in or a key that is not in the file is missed on the new dashboard.
  >>> RESTRICTION: never PHD_SECRET. It opens everything this dashboard has sealed. Git sign-ins go into the
  file opened, and the new dashboard seals them with a secret of its own.
*/

const HERE = "it describes this server. A new one has its own";
const DATA = "it names where this dashboard keeps its data. A new one has its own place";
const DEVELOPMENT = "for development and tests only";

export const ENVIRONMENT: Record<string, { in: string } | { out: string }> = {
  GOOGLE_OAUTH_CLIENT_ID: { in: "Sign in with Google: the client's id" },
  GOOGLE_OAUTH_CLIENT_SECRET: { in: "Sign in with Google: the client's secret" },
  GITHUB_OAUTH_CLIENT_ID: { in: "Sign in with GitHub: the client's id" },
  GITHUB_OAUTH_CLIENT_SECRET: { in: "Sign in with GitHub: the client's secret" },
  PHD_IDENTITY: { in: "Who checks the passwords: this dashboard, or Google Firebase" },
  PHD_FIREBASE_PROJECT: { in: "Firebase sign-in: the Google Cloud project" },
  PHD_FIREBASE_API_KEY: { in: "Firebase sign-in: the web API key" },
  PHD_FIREBASE_GOOGLE: { in: "Firebase sign-in: whether Google accounts are switched on" },
  PHD_FIREBASE_GITHUB_WEB_KEY: { in: "Firebase sign-in: the web key for GitHub accounts" },
  PHD_ALLOWED_EMAILS: { in: "The e-mail addresses that may sign up" },
  GITHUB_TOKEN: { in: "GitHub: the token for projects without a git sign-in of their own" },
  GH_TOKEN: { in: "GitHub: the same token under its other name" },
  GITLAB_TOKEN: { in: "GitLab: the token for projects without a git sign-in of their own" },
  PHD_S3_BUCKET: { in: "File storage of the S3 kind: the bucket" },
  PHD_S3_REGION: { in: "File storage of the S3 kind: the region" },
  PHD_S3_ENDPOINT: { in: "File storage of the S3 kind: the service's address" },
  PHD_S3_PREFIX: { in: "File storage of the S3 kind: the folder inside the bucket" },
  PHD_S3_ADDRESSING: { in: "File storage of the S3 kind: how the bucket is addressed" },
  AWS_ACCESS_KEY_ID: { in: "File storage of the S3 kind: the access key's id" },
  AWS_SECRET_ACCESS_KEY: { in: "File storage of the S3 kind: the access key's secret" },
  AWS_SESSION_TOKEN: { in: "File storage of the S3 kind: the token of a temporary access key" },
  AWS_REGION: { in: "File storage of the S3 kind: the region, under Amazon's name for it" },
  AWS_DEFAULT_REGION: { in: "File storage of the S3 kind: the region, under Amazon's older name for it" },
  PHD_DATABASE_URL: { in: "The PostgreSQL database: its address, with the password" },

  PHD_SECRET: { out: "the secret that seals this dashboard's credentials. A new dashboard makes its own" },
  PHD_CRON_SECRET: { out: "the password of the daily clean-up. A new dashboard makes its own" },
  PHD_SETUP_CODE: { out: "the code that claims a new dashboard once" },
  PHD_MODE: { out: HERE }, PHD_AUTH: { out: HERE }, PHD_PLATFORM: { out: HERE }, PHD_DISK_DURABLE: { out: HERE },
  PHD_PUBLIC_URL: { out: HERE }, PHD_ALLOWED_HOSTS: { out: HERE }, PHD_CLIENT_IP_HEADER: { out: HERE }, PHD_BACKUP_DIR: { out: HERE },
  PHD_DATABASE_ELSEWHERE: { out: HERE },
  PHD_LIVE_UPDATES: { out: HERE }, PHD_APP_NAME: { out: HERE }, PORT: { out: HERE }, PHD_SKILLS_MAX_MB: { out: HERE }, PHD_SKILLS_QUOTA_MB: { out: HERE },
  PHD_DOCS_QUOTA_MB: { out: HERE },
  K_SERVICE: { out: HERE }, K_REVISION: { out: HERE },
  PHD_DB_BACKEND: { out: DATA }, PHD_OBJECTS_BACKEND: { out: DATA }, PHD_DATA_DIR: { out: DATA }, PHD_SQLITE_FILE: { out: DATA }, PHD_OBJECTS_DIR: { out: DATA },
  PHD_PG_SCHEMA: { out: DATA }, PHD_GCP_PROJECT: { out: DATA }, GOOGLE_CLOUD_PROJECT: { out: DATA }, GCLOUD_PROJECT: { out: DATA },
  PHD_FIRESTORE_DATABASE: { out: DATA }, PHD_FIRESTORE_PREFIX: { out: DATA }, PHD_GCS_BUCKET: { out: DATA }, PHD_GCS_PREFIX: { out: DATA },
  FIRESTORE_EMULATOR_HOST: { out: DEVELOPMENT }, STORAGE_EMULATOR_HOST: { out: DEVELOPMENT },
  PHD_TEST_REAL_FIRESTORE: { out: DEVELOPMENT }, NODE_TEST_CONTEXT: { out: DEVELOPMENT },
};
