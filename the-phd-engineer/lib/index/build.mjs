/**
 * One index run: walk → Rust workspace → tech + libraries → features → dependency graph.
 * Returns the `ProjectIndex` exactly as `PUT /api/projects/{id}/index` stores it (shape:
 * dashboard `src/lib/store/types.ts`), plus the `RustFacet` when the project has Cargo manifests.
 *
 * >>> RULE: this module reads the disk and returns data. It does not talk to the dashboard and
 * does not write into the project — `lib/commands/index.mjs` does the sending, and the import
 * cache it is handed lives in the agent's own cache dir.
 */
import { MAX_CHILDREN, MAX_DEPTH, MAX_FILES, walkProject } from "./walk.mjs";
import { detectLibraries, detectTech, readStacks } from "./tech.mjs";
import { manifestWanted } from "../stacks.mjs";
import { deriveFeatures } from "./features.mjs";
import { buildDepGraph } from "./depgraph.mjs";
import { rustContext, rustFeatures, scanRust } from "./rust.mjs";
import { printable } from "../log.mjs";
import { partOf, plural } from "../progress.mjs";
import { listed } from "../services.mjs";

/**
 * What the caps of this folder took away, in one sentence, because a large project reaches several of them (#card1797). An empty
 * list: nothing.
 */
function capped({ docs, features, sourceFiles, manifests, cargoManifests, crates, libraries, found, named, maxFiles }) {
  const nothing = (n, why) => (n ? [`nothing of ${plural(n, "folder")} ${why}`] : []);
  const lists = [
    ...partOf(docs.files.length, found.documents, "document"),
    ...partOf(docs.undocumentedDirs.length, found.undocumented, "folder without a README", "folders without a README"),
    ...partOf(features.length, named, "feature"),
    ...partOf(sourceFiles.length, found.sources, "source file").map((part) => `the imports of ${part}`),
    ...partOf(manifests.length, found.manifests, "file").map((part) => `${part} that say what a part of the project is built with`),
    ...partOf(cargoManifests.length, found.cargos, "Cargo.toml file"),
    ...partOf(crates.length, found.crates, "crate"),
    ...partOf(libraries.length, found.libraries, "library", "libraries"),
    ...partOf(found.wide.length * MAX_CHILDREN, found.wide.reduce((n, w) => n + w.folders, 0), "folder").map((part) => `${part} in ${listed(found.wide.map((w) => printable(w.path) || "the top folder"))}`),
    ...nothing(found.deep, `deeper than ${MAX_DEPTH} levels`),
    ...nothing(found.late, `that come after ${plural(maxFiles, "file")}`),
    ...nothing(found.shut, "that phd may not read"),
  ];
  return lists.length ? [`The index names ${listed(lists, lists.length)}`] : [];
}

/**
 * @param {string} rootAbs
 * @param {{ cache?: object, skipDirs?: string[], from?: string, isApart?: Function, onPhase?: (phase: string) => void, maxFiles?: number, maxParseFiles?: number }} [opts]  see `walkProject` for all but `cache` and `onPhase`
 */
export async function buildProjectIndex(rootAbs, { cache = {}, skipDirs = [], from = "", isApart = null, onPhase = () => {}, maxFiles = MAX_FILES, maxParseFiles } = {}) {
  onPhase("walking files");
  const { dirTree, fullTree, sourceFiles, docs, found, cargoManifests, manifests, apart, sizeBytes, fileCount } = await walkProject(rootAbs, { skipDirs, from, isApart, wantManifest: manifestWanted(), maxFiles, maxParseFiles });

  onPhase("reading manifests");
  const rust = scanRust(rootAbs, cargoManifests);
  /* one reading of the manifests the walk found (lib/stacks.mjs) feeds both lists */
  const stacks = await readStacks(rootAbs, manifests);
  const techStack = await detectTech(rootAbs, rust?.tech ?? [], manifests, stacks);
  const libraries = await detectLibraries(rootAbs, rust?.libraries ?? [], manifests, stacks, found);
  found.crates = rust?.found ?? 0;
  const { features, found: named, leftOut } = await deriveFeatures(rootAbs, fullTree, rust ? rustFeatures(rust.crates, sourceFiles) : undefined);

  onPhase("parsing dependencies");
  /*
    >>> The cached import list of a `.rs` file was resolved against a particular set of crates.
    Add or move a crate and the same source resolves differently, so the cache is only valid for
    the crate layout it was built with.
  */
  const fingerprint = JSON.stringify((rust?.crates ?? []).map((c) => [c.name, c.dir, c.libIdent]));
  const usable = cache?.fingerprint === fingerprint && cache.files ? cache.files : {};
  const { graph, cache: files } = await buildDepGraph(sourceFiles, features, usable, { rust: rustContext(rust?.crates) });

  leftOut.push(...capped({ docs, features, sourceFiles, manifests, cargoManifests, crates: rust?.crates ?? [], libraries, found, named, maxFiles }));
  return {
    index: { sizeBytes, fileCount, techStack, dirTree, features, libraries, docs, depGraph: graph },
    rust: rust?.facet ?? null,
    cache: { fingerprint, files }, apart, leftOut,
    stats: { sourceFiles: sourceFiles.length, crates: rust?.crates.length ?? 0 },
  };
}
