import { randomBytes } from "node:crypto";
import { COLLECTION_PLAN, FOLDER_PLAN } from "../src/lib/backup/plan";
import { hashPassword, sha256hex } from "../src/lib/auth/crypto";
import { createInvite } from "../src/lib/auth/invites";
import { startDeviceFlow } from "../src/lib/auth/oauthServer";
import { startSession } from "../src/lib/auth/sessions";
import { mintToken } from "../src/lib/auth/tokens";
import { createUser, userIdFor } from "../src/lib/auth/users";
import { sealForgeToken } from "../src/lib/forgeAuth";
import { rememberVerified } from "../src/lib/githubHealth";
import { encryptSecret, tokenTail } from "../src/lib/secret";
import { getDocStore, getObjectStore, getStore } from "../src/lib/store";
import { TABLES, type Row } from "../src/lib/store/rows";
import type { DataStore } from "../src/lib/store/types";

/*
  A made-up workspace with something in every table, every collection and every folder, and one of each
  kind of credential the dashboard keeps. The credentials are made by the app's own functions, so they lie
  in the store the way the app writes them. Every value is random and lives in this process only.
*/

export type RawStore = DataStore & {
  rawTables(): Promise<string[]>; rawCount(table: string): Promise<number>; rawWrite(table: string, rows: Row[]): Promise<void>;
  rawReadAfter(table: string, after: string | null, limit: number): Promise<Row[]>;
};

/** Its last four letters are what the page shows of a token. They are no hex, so a search for them finds nothing by chance. */
const random = (end = "") => `${randomBytes(20).toString("hex")}${end}`;
export const PASSWORD = "correct horse battery";

const AT = new Date("2026-12-01T10:00:00Z").toISOString();

export interface FilledCredentials {
  store: RawStore;
  /** What must not be in the main file, by what it is: the values themselves, their hashes and their sealed form. */
  secrets: Record<string, string>;
  /** The git sign-ins' tokens as a person typed them, by label. */
  gitTokens: Record<string, string>;
  passwordHash: string;
}
export interface Filled extends FilledCredentials {
  projectId: string;
  /** Every stored file, by its key. */
  files: Map<string, Buffer>;
}

/** People, their ways to sign in, tokens, codes and git sign-ins. It writes no file. */
export async function fillCredentials(): Promise<FilledCredentials> {
  const store = (await getStore()) as RawStore, docs = await getDocStore();
  const secrets: Record<string, string> = {};

  /* people, and every way to sign in */
  const passwordHash = await hashPassword(PASSWORD);
  const owner = (await createUser({ email: "owner@example.com", name: "Olive Owner", role: "owner", passwordHash }))!;
  await createUser({ email: "member@example.com", name: "Max Member", role: "member", googleSub: "1234567890" });
  secrets["password hash"] = passwordHash;
  const cookie = /=([^;]+)/.exec((await startSession(owner.id, new Request("http://localhost/", { headers: { "user-agent": "test" } }))).setCookie)![1];
  Object.assign(secrets, { "session cookie": decodeURIComponent(cookie), "session id": (await docs.query("sessions"))[0].id });
  const api = await mintToken({ kind: "api", name: "a key", userId: owner.id, scopes: ["admin"] });
  Object.assign(secrets, { "access token": api.raw, "access token hash": api.token.id });
  const invite = await createInvite("guest@example.com", "member", "Olive Owner");
  Object.assign(secrets, { "invitation code": invite.code, "invitation code hash": sha256hex(invite.code) });
  const device = await startDeviceFlow({ clientName: "phd", scope: "write", origin: "http://localhost", ip: null });
  Object.assign(secrets, { "device code": String(device.device_code), "device code hash": sha256hex(String(device.device_code)), "code to type": String(device.user_code) });
  const code = random();
  await docs.set("oauthCodes", sha256hex(code), { clientId: "c1", userId: owner.id, expiresAt: AT });
  Object.assign(secrets, { "one-time code": code, "one-time code hash": sha256hex(code) });

  /* git sign-ins: sealed as today, and as before the origin was kept with the token */
  const gitTokens: Record<string, string> = { "GitHub work": `ghp_${random("ZQXJ")}`, "GitLab old": `glpat-${random("KVWQ")}` };
  const sealed = [sealForgeToken(gitTokens["GitHub work"], "https://api.github.com", "4711"), encryptSecret(gitTokens["GitLab old"])];
  for (const [i, [label, token]] of Object.entries(gitTokens).entries()) {
    const cred = await store.createForgeCredential({ label, host: i ? "gitlab" : "github", tokenType: "pat", tokenEnc: sealed[i], tokenTail: tokenTail(token), username: "olive" });
    Object.assign(secrets, { [`${label} token`]: token, [`${label} sealed`]: sealed[i], [`${label} last letters`]: tokenTail(token) });
    if (!i) { await rememberVerified(cred.id, sealed[i]); secrets[`${label} hash of the sealed token`] = sha256hex(sealed[i]); }
  }
  const legacy = random();
  await store.rawWrite("api_keys", [{ id: "k1", name: "old key", key_hash: sha256hex(legacy), created_at: AT }]);
  Object.assign(secrets, { "old API key": legacy, "old API key hash": sha256hex(legacy) });
  return { store, secrets, gitTokens, passwordHash };
}

export async function fillWorkspace(): Promise<Filled> {
  const credentials = await fillCredentials(), { store, secrets } = credentials;
  const docs = await getDocStore(), objects = getObjectStore();
  const project = await store.createProject({ name: "Bench – Übersicht 東京", slug: "bench" });
  const other = await store.createProject({ name: "Old one", slug: "old-one" });
  // Before the app refused them, a token could stand in a repository address. One is in the bin by now.
  const inAddress = random(), inBin = random(), inQuery = random();
  for (const [id, url] of [[project.id, `https://olive:${inAddress}@github.com/acme/bench.git`], [other.id, `https://x-token:${inBin}@gitlab.example.com/acme/old`]] as const) {
    // Without the column of #card1611, as a release before it wrote a project. The backup has to load that too.
    const row = { ...(await store.rawReadAfter("projects", null, 100)).find((r) => r.id === id)! };
    delete row.app_accounts;
    await store.rawWrite("projects", [{ ...row, repo_url: url, github_url: `https://github.com/acme/x?access_token=${inQuery}` }]);
  }
  const [signIn] = await store.listForgeCredentials();
  await store.setAppAccount(project.id, "sales_app", { repoUrl: "https://github.com/demo-work/sales_app", forgeCredentialId: signIn.id });
  Object.assign(secrets, { "token in an address": inAddress, "token in an address in the bin": inBin, "token in a query": inQuery });
  const lane = (await store.listColumns((await store.listBoards(project.id))[0].id))[0].id;
  const card = await store.createCard({ columnId: lane, title: "Say \"hello\" \\ 🚀", kind: "task" });
  const gone = await store.createCard({ columnId: lane, title: "Deleted", kind: "bug" });
  await store.deleteCard(gone.id, { by: "you", personId: userIdFor("member@example.com") });
  await store.addMemory({ projectId: project.id, content: "Remember this", author: "ai" });
  for (let i = 0; i < 3; i++) await store.createDoc({ projectId: project.id, kind: "dev", title: `Page ${i}`, content: `# Page ${i}\n\nLine two`, syncPath: `dev documentation/p${i}.md` });
  await store.deleteProject(other.id);
  // Whatever no function above has filled gets a row, so that no table is empty.
  for (const table of TABLES) if (!(await store.rawCount(table))) await store.rawWrite(table, [{ id: `${table}-1`, project_id: project.id, name: `a row of ${table}`, card_id: card.id, created_at: AT }]);

  const ofOwner = { project: project.id, session: "11111111-2222-4333-8444-555555555555", computer: "dev_1", skill: "release-check" };
  await docs.set("claudeSessions", ofOwner.session, { title: "A session", projectId: project.id });
  await docs.set("devices", ofOwner.computer, { name: "a-mac", lastSeenAt: AT });
  await docs.set("skills", ofOwner.skill, { description: "Checks a release" });
  await docs.set("settings", "files", { binRetentionDays: 30 });
  await docs.set("settings", "selfcheck", { at: AT });
  // What a computer sent about the project that is in the bin now comes back with it.
  await docs.set(`gitSnapshots/${other.id}`, ofOwner.computer, { of: "the project in the bin" });
  for (const [name, choice] of Object.entries(COLLECTION_PLAN)) {
    const coll = "in" in choice && choice.per ? `${name}/${ofOwner[choice.per]}` : ["claudeTurns", "claudeParts"].includes(name) ? `${name}/${ofOwner.session}` : name;
    if (!(await docs.query(coll, { limit: 1 })).length) await docs.set(coll, "one", { of: name, list: [1, { deep: true }], none: null });
  }

  const files = new Map<string, Buffer>();
  for (const folder of Object.keys(FOLDER_PLAN)) files.set(`${folder}one.txt`, Buffer.from(`a file of ${folder}`));
  files.set("rich/empty.txt", Buffer.alloc(0));
  files.set(`assets/${project.id}/Müller – ${"long ".repeat(30)}name 東京.png`, randomBytes(70_000));
  files.set("drive/deep/er/and/deeper.bin", randomBytes(512));
  for (const [key, body] of files) await objects.put(key, body);
  return { ...credentials, projectId: project.id, files };
}
