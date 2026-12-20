import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { PUBLIC_PATH_RULES } from "../src/lib/auth/policy";
import { SWEEP_MARKER_PREFIX, SWEPT_PREFIXES } from "../src/lib/store/objectKey";

/*
  The other clouds: deploy/CLOUDS.md (the guide), deploy/server/ (the kit for a rented server)
  and the code, held to each other.

  >>> WHY: none of the three can be run from the build machine. There is no AWS account, no Utho
  account and no Docker daemon here. What CAN be checked is that they agree: a setting the guide
  tells a person to write under a name the app never reads, a port the kit proxies to that the
  image does not listen on, a clean-up rule whose folder is not the app's folder. Each of those
  would otherwise be found by a person at a terminal on a server they are paying for.

  >>> RESTRICTION: this proves agreement, not that a real cloud accepts the commands.
  deploy/CLOUDS.md, "What was not run", says so to the reader.
*/

const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");

const guide = read("deploy/CLOUDS.md");
const compose = read("deploy/server/compose.yaml");
const caddyfile = read("deploy/server/caddy/Caddyfile");
const envExample = read("deploy/server/phd.env.example");
const dockerfile = read("Dockerfile");

/** Every source file of the app as one text: a setting "is read" when its name stands in it as a string or after `process.env.`. */
const source = (() => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|cjs|mjs)$/.test(name)) out.push(readFileSync(full, "utf8"));
    }
  };
  walk(path.join(root, "src"));
  walk(path.join(root, "server"));
  return out.join("\n");
})();
const appReads = (name: string): boolean =>
  source.includes(`process.env.${name}`) || source.includes(`"${name}"`) || source.includes(`'${name}'`);

/*
  Names that are real but are not read by this app's own code.
  - GOOGLE_APPLICATION_CREDENTIALS: read by Google's library (Application Default Credentials).
  - PHD_DOMAIN: the kit's own setting. compose.yaml and the Caddyfile read it (checked below).
  - AWS_ACCOUNT_ID: a placeholder inside commands in the guide, never a setting.
*/
const NOT_THE_APPS = new Set(["GOOGLE_APPLICATION_CREDENTIALS", "PHD_DOMAIN", "AWS_ACCOUNT_ID"]);

const imagePort = (() => {
  const port = /\bPORT=(\d+)/.exec(dockerfile)?.[1];
  const exposed = /^EXPOSE (\d+)$/m.exec(dockerfile)?.[1];
  assert.ok(port, "the Dockerfile sets PORT");
  assert.equal(exposed, port, "the Dockerfile exposes the port it listens on");
  return port;
})();

/** The fenced blocks of one language in the guide, in order. */
function blocks(lang: string): string[] {
  const out: string[] = [];
  const fence = new RegExp("^[ \\t]*```" + lang + "\\n([\\s\\S]*?)\\n[ \\t]*```$", "gm");
  for (const m of guide.matchAll(fence)) out.push(m[1]);
  return out;
}
type Json = Record<string, unknown>;
const jsonBlocks = blocks("json").map((text) => JSON.parse(text) as Json);
const oneWith = (key: string): Json => {
  const found = jsonBlocks.filter((b) => key in b);
  assert.equal(found.length, 1, `exactly one JSON block in the guide has "${key}"`);
  return found[0];
};

test("the guide's JSON is valid, and there is one block of each kind", () => {
  assert.equal(jsonBlocks.length, 4);
  for (const key of ["Statement", "CORSRules", "Rules", "containerPort"]) oneWith(key);
});

test("the S3 policy in the guide grants exactly what the driver asks for", () => {
  const driver = new Set(read("src/lib/store/s3Objects.ts").match(/s3:[A-Za-z]+/g));
  assert.ok(driver.size >= 5, "the driver's own message names its permissions");
  const statements = oneWith("Statement").Statement as { Effect: string; Action: string[]; Resource: string }[];
  const granted = new Set(statements.flatMap((s) => s.Action));
  assert.deepEqual([...granted].sort(), [...driver].sort());
  for (const s of statements) {
    assert.equal(s.Effect, "Allow");
    // Object permissions on the objects, the listing permission on the bucket: S3 ignores them the other way round.
    const onObjects = s.Resource.endsWith("/*");
    assert.equal(s.Action.includes("s3:ListBucket"), !onObjects, `${s.Action.join(",")} on ${s.Resource}`);
  }
});

test("the clean-up rules in the guide name the app's own folders and can never empty the bucket", () => {
  type Rule = { ID: string; Status: string; Filter: { Prefix: string }; Expiration?: { Days: number }; AbortIncompleteMultipartUpload?: { DaysAfterInitiation: number } };
  const rules = oneWith("Rules").Rules as Rule[];
  const deleting = rules.filter((r) => r.Expiration);
  assert.deepEqual(deleting.map((r) => r.Filter.Prefix).sort(), [SWEEP_MARKER_PREFIX, "skills/staging/"].sort());
  assert.ok(SWEPT_PREFIXES.includes("skills/staging/"), "skills/staging/ is still a folder the app sweeps");
  for (const r of rules) {
    assert.equal(r.Status, "Enabled");
    // >>> The dangerous rule: a deleting rule over the whole bucket would delete every stored file.
    if (r.Expiration) assert.notEqual(r.Filter.Prefix, "", `${r.ID} must not cover the whole bucket`);
  }
  const aborting = rules.filter((r) => r.AbortIncompleteMultipartUpload);
  assert.equal(aborting.length, 1);
  assert.equal(aborting[0].Expiration, undefined, "the rule that cancels unfinished uploads deletes nothing else");
  assert.match(guide, /replaces every lifecycle rule the bucket already has/);
});

test("the CORS rule in the guide allows what the browser really sends", () => {
  const rules = oneWith("CORSRules").CORSRules as { AllowedOrigins: string[]; AllowedMethods: string[]; AllowedHeaders: string[] }[];
  assert.equal(rules.length, 1);
  assert.ok(rules[0].AllowedMethods.includes("PUT"));
  assert.ok(rules[0].AllowedHeaders.map((h) => h.toLowerCase()).includes("content-type"));
  for (const origin of rules[0].AllowedOrigins) assert.match(origin, /^https:\/\//, "never a wildcard, never plain http");
  // The one header the browser adds to a signed upload (src/lib/skills/clientUpload.ts keeps only these).
  assert.match(read("src/lib/skills/clientUpload.ts"), /\^\(content-type\|x-goog-/);
  assert.match(guide, /replaces the CORS rules the bucket already has/);
});

test("the ECS container in the guide matches the image, and keeps every secret out of plain settings", () => {
  const c = oneWith("containerPort") as { containerPort: number; environment: { name: string; value: string }[]; secrets: { name: string; valueFrom: string }[] };
  assert.equal(String(c.containerPort), imagePort);
  const plain = c.environment.map((e) => e.name);
  const secret = c.secrets.map((s) => s.name);
  for (const name of [...plain, ...secret]) assert.ok(appReads(name) || NOT_THE_APPS.has(name), `${name} is a setting something reads`);
  for (const name of ["PHD_SECRET", "PHD_SETUP_CODE", "PHD_CRON_SECRET", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]) {
    assert.ok(secret.includes(name), `${name} is handed over as a secret`);
    assert.ok(!plain.includes(name), `${name} is never a plain setting`);
  }
  const health = /--health-check-path (\S+)/.exec(guide)?.[1];
  assert.ok(health && PUBLIC_PATH_RULES.exact.includes(health), "the health check asks a path that answers without sign-in");
});

test("every setting the guide names is one something reads", () => {
  const named = new Set(guide.match(/\b(?:PHD|AWS|GOOGLE)_[A-Z0-9_]+\b/g));
  assert.ok(named.size > 15);
  const unknown = [...named].filter((n) => !appReads(n) && !NOT_THE_APPS.has(n));
  assert.deepEqual(unknown, []);
});

test("every route the guide calls exists, and the two it calls with the cron secret are under the public prefix", () => {
  const routes = new Set(guide.match(/\/api\/[a-z]+(?:\/[a-z]+)*/g));
  assert.ok(routes.has("/api/health") && routes.has("/api/cron/setup") && routes.has("/api/cron/housekeeping"));
  for (const route of routes) {
    assert.ok(existsSync(path.join(root, "src/app", route, "route.ts")), `${route} has a route file`);
    if (route.startsWith("/api/cron/")) assert.ok(PUBLIC_PATH_RULES.prefixes.includes("/api/cron/"));
  }
});

test("the deploy script still has the step the guide tells an AWS or Utho host to run", () => {
  assert.match(guide, /deploy\.sh provision /);
  assert.match(read("deploy/deploy.sh"), /^\s*provision\|/m);
});

test("links and anchors in the guides and in the kit's README resolve, into other pages too", () => {
  const slug = (heading: string) => heading.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9 -]/g, "").trim().replace(/ /g, "-");
  const anchorsOf = (text: string) => new Set([...text.matchAll(/^#{1,4} (.+)$/gm)].map((m) => slug(m[1])));
  for (const rel of ["deploy/CLOUDS.md", "deploy/server/README.md", "deploy/GOOGLE-UTHO.md"]) {
    const text = read(rel);
    const anchors = anchorsOf(text);
    for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^https?:\/\//.test(target)) continue;
      if (target.startsWith("#")) { assert.ok(anchors.has(target.slice(1)), `${rel}: ${target}`); continue; }
      const [file, anchor] = target.split("#");
      const full = path.join(root, path.dirname(rel), file);
      assert.ok(existsSync(full), `${rel}: ${target}`);
      // A heading renamed in ANOTHER page breaks the link just as silently as one renamed here.
      if (anchor && file.endsWith(".md")) assert.ok(anchorsOf(readFileSync(full, "utf8")).has(anchor), `${rel}: ${target} (no such heading in ${file})`);
    }
  }
});

/*
  deploy/GOOGLE-UTHO.md: the app on Cloud Run, the files in Utho. The page a person follows with
  their own Google Cloud project and their own bucket, held to the script and the app it describes.
*/
test("the Google Cloud + Utho page names only flags the deploy script takes, settings the app reads, and checks the app really shows", () => {
  const page = read("deploy/GOOGLE-UTHO.md");
  const script = read("deploy/deploy.sh");
  const flags = new Set(page.match(/(?<![\w-])--[a-z0-9][a-z0-9-]*/g));
  // Flags of other programs the page shows in its commands (gcloud, the AWS command line).
  const OTHERS = new Set(["--data-file", "--endpoint-url", "--bucket", "--cors-configuration"]);
  assert.ok(flags.has("--objects") && flags.has("--s3-bucket") && flags.has("--s3-endpoint") && flags.has("--files-copied"));
  for (const f of flags) {
    if (OTHERS.has(f)) continue;
    assert.ok(new RegExp(`^\\s*${f}(\\|[a-z-]+)*\\)`, "m").test(script), `deploy.sh does not take ${f}`);
  }
  for (const name of new Set(page.match(/\b(?:PHD|AWS|GOOGLE)_[A-Z0-9_]+\b/g))) assert.ok(appReads(name), `${name} is read by nothing`);
  // The secrets' names are the script's own, for the default service name.
  for (const secret of ["phd-engineer-s3-access-key-id", "phd-engineer-s3-secret-access-key", "phd-engineer-firebase-api-key"]) {
    assert.ok(page.includes(secret));
    assert.ok(script.includes(`"\${SERVICE}-${secret.slice("phd-engineer-".length)}"`), `deploy.sh names the secret ${secret} differently`);
  }
  assert.match(script, /^SERVICE="\$\{PHD_SERVICE:-\$\{K_SERVICE:-phd-engineer\}\}"$/m);
  // The Firebase half: the flag, and the settings the page says the service gets, are the ones the app reads.
  assert.ok(flags.has("--identity"));
  for (const name of ["PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_GOOGLE"]) assert.ok(page.includes(name) && script.includes(name), `${name}: the page and the script must both name it`);
  // Every line of the "Checking it" table is a label Settings → Cloud shows.
  const status = read("src/lib/cloudStatus.ts") + read("src/lib/auth/signInCheck.ts");
  const table = page.slice(page.indexOf("\n## Checking it\n"), page.indexOf("\n## The first sign-in\n"));
  const labels = [...table.matchAll(/^\| \*\*([^*]+)\*\* \|/gm)].map((m) => m[1]);
  assert.deepEqual(labels, ["File storage", "File privacy", "Bucket folders", "Big files", "Passwords (Firebase)", "Sign-in"]);
  for (const label of labels) assert.ok(status.includes(`"${label}"`), `Settings → Cloud has no line "${label}"`);
  // What the script tells a person to read is there, and the page is honest about what was not run.
  assert.ok(script.includes("deploy/GOOGLE-UTHO.md"));
  assert.match(page, /^## What was not run$/m);
  // The refusal the page quotes is the script's own sentence.
  assert.ok(script.includes("The running service keeps its files in $now. This run would point it at $want, where those files are not"));
  assert.match(page, /The running service keeps its files in gs:\/\/\S+\. This run would point it at\ns3:\/\/\S+ at https:\/\/\S+, where those files are not/);
});

test("the guide says what was not run, and lists its sources once each", () => {
  assert.match(guide, /^## What was not run$/m);
  const sources = guide.slice(guide.indexOf("\n## Sources\n")).match(/^- (\S+)$/gm) ?? [];
  assert.ok(sources.length >= 20);
  assert.equal(new Set(sources).size, sources.length);
  for (const line of sources) assert.match(line, /^- https:\/\/[a-z0-9.-]+\//);
});

test("the kit's settings file names only settings something reads, and holds no value for a secret", () => {
  const lines = envExample.split("\n").filter((l) => /^#?[A-Z][A-Z0-9_]*=/.test(l));
  const names = lines.map((l) => l.replace(/^#/, "").split("=")[0]);
  for (const name of names) assert.ok(appReads(name) || NOT_THE_APPS.has(name), `${name} is a setting something reads`);
  for (const needed of ["PHD_DOMAIN", "PHD_SECRET", "PHD_SETUP_CODE", "PHD_CRON_SECRET", "PHD_GCP_PROJECT", "PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]) {
    assert.ok(names.includes(needed), `${needed} is in the example`);
  }
  for (const line of lines) {
    const [name, value] = [line.replace(/^#/, "").split("=")[0], line.slice(line.indexOf("=") + 1)];
    // The one line with a value is a path inside the container, not a secret.
    if (name === "GOOGLE_APPLICATION_CREDENTIALS") assert.equal(value, "/run/phd/google-credentials.json");
    else assert.equal(value, "", `${name} ships empty`);
  }
  // PHD_MODE and PHD_PUBLIC_URL are set by compose.yaml, so that one line (PHD_DOMAIN) says the address.
  assert.ok(!names.includes("PHD_PUBLIC_URL") && !names.includes("PHD_MODE"));
});

test("the kit proxies to the port the image listens on, and only Caddy is published", () => {
  const [appPart, caddyPart] = compose.split(/^  caddy:$/m);
  assert.ok(caddyPart, "compose.yaml has a caddy service after the app");
  assert.match(appPart, new RegExp(`expose:\\n\\s+- "${imagePort}"`));
  assert.doesNotMatch(appPart, /^\s+ports:/m, "the app's port is never published: Docker publishes past the server's firewall");
  assert.deepEqual(caddyPart.match(/^\s+- "(\d+:\d+(?:\/udp)?)"$/gm)?.map((l) => l.trim()), ['- "80:80"', '- "443:443"', '- "443:443/udp"']);
  assert.match(caddyfile, new RegExp(`^reverse_proxy app:${imagePort}$`, "m"));
  assert.match(caddyfile, /^\{\$PHD_DOMAIN\}$/m);
  assert.match(compose, /PHD_PUBLIC_URL: https:\/\/\$\{PHD_DOMAIN:\?/);
  assert.match(compose, /PHD_MODE: hosted/);
});

test("the kit's health check asks a path that answers without sign-in, on the image's port", () => {
  const url = /fetch\('http:\/\/127\.0\.0\.1:(\d+)(\/[a-z/]+)'\)/.exec(compose);
  assert.ok(url, "the health check fetches a local address");
  assert.equal(url[1], imagePort);
  assert.ok(PUBLIC_PATH_RULES.exact.includes(url[2]));
});

test("the kit mounts Caddy's folder, and the credential folder read-only", () => {
  assert.match(compose, /- \.\/caddy:\/etc\/caddy:ro/);
  assert.doesNotMatch(compose, /Caddyfile:\/etc\/caddy/, "the image's page: never mount the Caddyfile itself");
  assert.match(compose, /- \.\/secrets:\/run\/phd:ro/);
  assert.match(compose, /- caddy_data:\/data/);
});

test("what holds secrets stays out of the repository and out of the image", () => {
  const ignored = read("deploy/server/.gitignore").split("\n");
  assert.ok(ignored.includes("phd.env") && ignored.includes("secrets/"));
  const dockerIgnored = read(".dockerignore").split("\n");
  assert.ok(dockerIgnored.includes("deploy"), "the build never sees deploy/, where phd.env and secrets/ live");
  assert.ok(dockerIgnored.includes(".env*"));
  assert.match(guide, /Never copy a service-account key \(Kind B\) into an image/);
});
