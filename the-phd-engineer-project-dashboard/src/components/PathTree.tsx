import { buildTree, type TreeNode } from "./skills/fileView";
import { plural } from "@/lib/fmt";

/**
 * A long list of paths as folders that open and close: the repository's Markdown files, the folders
 * with no README, the screenshots. The tree itself is the one the Skills page draws (`buildTree`).
 *
 * >>> WHY names are shown as they are on disk and not in plain words, as in DocPageList: these are
 * files someone looks up in an editor or a terminal. They have no title to read instead.
 */
export function PathTree({ paths, noun, href }: {
  paths: readonly string[];
  /** What one path is: "file", "folder". Folder rows count them. */
  noun: string;
  /** Where a path opens. Left out, the names are only listed. */
  href?: (path: string) => string;
}) {
  const [only, ...others] = buildTree(paths.map(path => ({ path, size: 0 }))).children;
  if (!only) return null;
  return <Branch nodes={[only, ...others]} noun={noun} href={href} top open={!others.length} />;
}

/** `open`: the folders of this level start open. Only for a folder that is the whole list. */
function Branch({ nodes, noun, href, top, open }: { nodes: TreeNode[]; noun: string; href?: (path: string) => string; top?: boolean; open?: boolean }) {
  return (
    <ul className={`path-tree${top ? " mono-list scroll-box" : ""}`}>
      {nodes.map(n => n.dir ? (
        <li key={`folder:${n.path}`}>
          <details open={open}>
            <summary>{n.name} <span className="meta">{plural(n.files, noun)}</span></summary>
            <Branch nodes={n.children} noun={noun} href={href} />
          </details>
        </li>
      ) : <li key={n.path}>{href ? <a className="link" href={href(n.path)} target="_blank" rel="noreferrer">{n.name}</a> : n.name}</li>)}
    </ul>
  );
}

/** The pictures of the user documentation, in the folders they are kept in. Shared by both readers. */
export function Screenshots({ images }: { images: readonly { name: string; url: string }[] }) {
  if (!images.length) return null;
  const url = new Map(images.map(i => [i.name, i.url]));
  return (
    <details>
      <summary className="link">Screenshots ({images.length})</summary>
      {/* A link to one page names its pictures without folders, so two of them can share a name.
          A tree would draw those as one: list them. */}
      {url.size < images.length
        ? <ul className="mono-list scroll-box">{images.map(i => <li key={i.url}><a className="link" href={i.url} target="_blank" rel="noreferrer">{i.name}</a></li>)}</ul>
        : <PathTree paths={[...url.keys()]} noun="picture" href={path => url.get(path)!} />}
    </details>
  );
}

/**
 * Folder paths for a PathTree, where a listed folder can hold another listed one. A tree draws such
 * a folder as a row to open, so the folder's own place in the list goes inside it.
 */
export function folderPaths(dirs: readonly string[]): string[] {
  const holds = new Set(dirs.flatMap(d => d.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  return dirs.map(d => holds.has(d) ? `${d}/(this folder)` : d);
}
