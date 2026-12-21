// Language totals use metadata already collected during indexing. No new file reads.
import path from "node:path";
const groups = {
  TypeScript: "ts tsx mts cts", JavaScript: "js jsx mjs cjs", Python: "py pyw pyi", Rust: "rs", Go: "go",
  Java: "java", Kotlin: "kt kts", Swift: "swift", Dart: "dart", PHP: "php phtml", Ruby: "rb erb",
  C: "c h", "C++": "cc cpp cxx hpp hh hxx", "C#": "cs csx", "F#": "fs fsx", "Objective-C": "m",
  "Objective-C++": "mm", HTML: "html htm", CSS: "css", SCSS: "scss", Sass: "sass", Less: "less",
  Vue: "vue", Svelte: "svelte", Astro: "astro", SQL: "sql", Shell: "sh zsh bash fish", PowerShell: "ps1 psm1",
  Scala: "scala", Lua: "lua", Elixir: "ex exs", Erlang: "erl", Clojure: "clj cljs", Haskell: "hs",
  R: "r", Julia: "jl", Zig: "zig", Perl: "pl pm", Solidity: "sol", Groovy: "groovy", Assembly: "s asm",
  Jinja: "jinja jinja2 j2", GraphQL: "graphql gql", HCL: "tf hcl", "Visual Basic": "vb", "Vim Script": "vim",
};
const extensions = new Map(Object.entries(groups).flatMap(([name, exts]) => exts.split(" ").map(e => ["." + e, name])));
const exact = new Map([["dockerfile", "Dockerfile"], ["makefile", "Makefile"], ["cmakelists.txt", "CMake"]]);

export function countLanguage(totals, rel, bytes) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || /(?:^|\/)(?:\.phd|\.claude|generated|\.generated|third_party|external-libs)(?:\/|$)/i.test(rel)) return;
  const name = path.basename(rel).toLowerCase();
  if (/(?:\.min\.(?:js|css)|\.generated\.\w+|\.g\.dart|_pb2\.py|\.pb\.go)$/.test(name)) return;
  const language = exact.get(name) ?? extensions.get(path.extname(name));
  if (!language) return;
  const stat = totals.get(language) ?? { name: language, bytes: 0, files: 0 };
  stat.bytes += bytes;
  stat.files++;
  totals.set(language, stat);
}
