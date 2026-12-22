// Run before uploading the dashboard's Docker context. Only the agent's npm
// distribution is needed. Exclude private reference books and local state.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, renameSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dashboard = fileURLToPath(new URL("../", import.meta.url));
const agent = resolve(dashboard, "../the-phd-engineer");
const dest = join(dashboard, "server/phd-agent.tgz");
const work = mkdtempSync(join(tmpdir(), "phd-pack-"));
function pack(cwd, ...args) {
  return JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", ...args], {
    cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, npm_config_cache: join(work, ".npm"), NODE_DISABLE_COMPILE_CACHE: "1" },
  }))[0];
}
const pending = dest + "." + process.pid + ".tmp";
try {
  const pkg = JSON.parse(readFileSync(join(agent, "package.json"), "utf8"));
  if (pkg.name !== "the-phd-engineer" || pkg.bin?.phd !== "bin/cli.mjs") throw Error("Unexpected agent package");
  const { files } = pack(agent, "--dry-run");
  for (const { path } of files) {
    if (path.startsWith("books/")) continue;
    const src = resolve(agent, path);
    if (!src.startsWith(agent + sep) || !lstatSync(src).isFile() ||
        /(^|\/)(\.env[^/]*|\.npmrc|\.git|\.phd|\.phd\.json|phd\.config\.json|\.DS_Store|id_rsa|id_ed25519)$|\.(pem|key|sqlite|log|pdf)$/i.test(path))
      throw Error("Unexpected file in agent package: " + path);
    const dst = join(work, path);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
  const result = pack(work);
  for (const path of ["bin/cli.mjs", "SKILL.md", "lib/index/languages.mjs", "lib/git.mjs"])
    if (!result.files.some(f => f.path === path)) throw Error("Missing agent file: " + path);
  copyFileSync(join(work, result.filename), pending);
  const sha256 = createHash("sha256").update(readFileSync(pending)).digest("hex");
  renameSync(pending, dest);
  writeFileSync(dest + ".json", JSON.stringify({ version: result.version, sha256 }) + "\n");
  console.log("Packaged", result.name, result.version, result.entryCount, "files,", result.size, "bytes");
} finally {
  rmSync(pending, { force: true });
  rmSync(work, { recursive: true, force: true });
}
