/**
 * One index run: walk → Rust workspace → tech + libraries → features → dependency graph.
 * Returns the `ProjectIndex` exactly as `PUT /api/projects/{id}/index` stores it (shape:
 * dashboard `src/lib/store/types.ts`), plus the `RustFacet` when the project has Cargo manifests.
 *
 * >>> RULE: this module reads the disk and returns data. It does not talk to the dashboard and
 * does not write into the project — `lib/commands/index.mjs` does the sending, and the import
 * cache it is handed lives in the agent's own cache dir.
 */
import { walkProject } from "./walk.mjs";
import { detectLibraries, detectTech, readStacks } from "./tech.mjs";
import { manifestWanted } from "../stacks.mjs";
import { deriveFeatures } from "./features.mjs";
import { buildDepGraph } from "./depgraph.mjs";
import { rustContext, rustFeatures, scanRust } from "./rust.mjs";

/**
 * @param {string} rootAbs
 * @param {{ cache?: object, skipDirs?: string[], from?: string, isApart?: Function, onPhase?: (phase: string) => void }} [opts]  `skipDirs`, `from`, `isApart`: see `walkProject`
 */
export async function buildProjectIndex(rootAbs, { cache = {}, skipDirs = [], from = "", isApart = null, onPhase = () => {} } = {}) {
  onPhase("walking files");
  const { dirTree, fullTree, sourceFiles, docs, found, cargoManifests, manifests, apart, sizeBytes, fileCount } = await walkProject(rootAbs, { skipDirs, from, isApart, wantManifest: manifestWanted() });

  onPhase("reading manifests");
  const rust = scanRust(rootAbs, cargoManifests);
  /* one reading of the manifests the walk found (lib/stacks.mjs) feeds both lists */
  const stacks = await readStacks(rootAbs, manifests);
  const techStack = await detectTech(rootAbs, rust?.tech ?? [], manifests, stacks);
  const libraries = await detectLibraries(rootAbs, rust?.libraries ?? [], manifests, stacks);
  const { features, leftOut } = await deriveFeatures(rootAbs, fullTree, rust ? rustFeatures(rust.crates, sourceFiles) : []);

  onPhase("parsing dependencies");
  /*
    >>> The cached import list of a `.rs` file was resolved against a particular set of crates.
    Add or move a crate and the same source resolves differently, so the cache is only valid for
    the crate layout it was built with.
  */
  const fingerprint = JSON.stringify((rust?.crates ?? []).map((c) => [c.name, c.dir, c.libIdent]));
  const usable = cache?.fingerprint === fingerprint && cache.files ? cache.files : {};
  const { graph, cache: files } = await buildDepGraph(sourceFiles, features, usable, { rust: rustContext(rust?.crates) });

  const part = (some, all, what) => some.length < all ? [`${some.length} of ${all} ${what}`] : [];
  const lists = [...part(docs.files, found.documents, "documents"), ...part(docs.undocumentedDirs, found.undocumented, "folders without a README")];
  if (lists.length) leftOut.push(`The index names ${lists.join(" and ")}`);
  return {
    index: { sizeBytes, fileCount, techStack, dirTree, features, libraries, docs, depGraph: graph },
    rust: rust?.facet ?? null,
    cache: { fingerprint, files }, apart, leftOut,
    stats: { sourceFiles: sourceFiles.length, crates: rust?.crates.length ?? 0 },
  };
}
