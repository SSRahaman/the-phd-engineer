/**
 * The regex tier's per-language tables (§3.2): definition patterns, keyword stoplists and the
 * import patterns. `regex.mjs` applies them; this file only describes languages.
 *
 * A definition rule is `{ re, kind, name, where, container?, func?, exp?, ns?, pseudo? }`:
 * - `re` runs over the comment-free source with the `m` flag; `name` is the capture holding the
 *   name (its position is the definition's line); `kind` is a kind or `(m) => kind`.
 * - `where`: `top` (module level, or directly inside a namespace), `member` (directly in the body
 *   of a class-like container), `any` (either; a Python `def` becomes a method in a class).
 *   Anything inside a function body is a local, never a definition (§2.4).
 * - `container`: opens a body other definitions can be members of (class, interface, struct…);
 *   `ns`: a namespace or module whose body still counts as top level; `pseudo`: a container
 *   that is not itself a definition (a Rust `impl`, a Swift `extension`), naming its target type.
 * - `func`: a function-like body: what is declared inside is local (the binding filter's scopes).
 * - `exp(m, name)`: exported or public (flag bit 0).
 *
 * >>> WHY patterns per line and not a parser: this tier is the fallback every user has until the
 * grammars are vendored (§3.2), and it must cost almost nothing. Its gaps are measured in the
 * spike (definition recall 33–100% by language) and its precision is helped by the kind rule and
 * the approximate binding filter (`regex.mjs`).
 */

const JSID = "[A-Za-z_$][\\w$]*";
const ID = "[A-Za-z_]\\w*";
const lineRe = (s) => new RegExp(s, "gm");

/** A value that starts a function: `function`, `async`, an arrow (checked by the caller), a class. */
export const FN_VALUE = /^(?:async\b|function\b|class\b)/;

const TS_MODS = "(?:(?:public|private|protected|static|readonly|override|abstract|declare|async|accessor)[ \\t]+)*";
const TS_DECOS = "(?:@[\\w.$]+(?:\\([^()\\n]*(?:\\([^()\\n]*\\)[^()\\n]*)*\\))?[ \\t]+)*";

const JS_RULES = [
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(default[ \\t]+)?(?:declare[ \\t]+)?(?:async[ \\t]+)?function\\b[ \\t]*\\*?[ \\t]*(${JSID})`), kind: "function", name: 3, where: "top", func: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${TS_DECOS}(export[ \\t]+)?(default[ \\t]+)?(?:declare[ \\t]+)?(?:abstract[ \\t]+)?class[ \\t]+(${JSID})`), kind: "class", name: 3, where: "top", container: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(?:declare[ \\t]+)?interface[ \\t]+(${JSID})`), kind: "interface", name: 2, where: "top", container: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(?:declare[ \\t]+)?type[ \\t]+(${JSID})[ \\t]*(?:<[^=\\n]*>)?[ \\t]*=`), kind: "type", name: 2, where: "top", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(?:declare[ \\t]+)?(?:const[ \\t]+)?enum[ \\t]+(${JSID})`), kind: "enum", name: 2, where: "top", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(?:declare[ \\t]+)?(?:namespace|module)[ \\t]+(${JSID})[ \\t]*\\{`), kind: "namespace", name: 2, where: "top", container: true, ns: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(export[ \\t]+)?(?:declare[ \\t]+)?(const|let|var)[ \\t]+(${JSID})[ \\t]*(?:[!]?[ \\t]*:[^=\\n]+)?=(?!=)`), kind: "value", name: 3, where: "top", exp: (m) => !!m[1], decl: 2 },
  { re: lineRe(`^[ \\t]*(?:module\\.)?exports\\.(${JSID})[ \\t]*=(?!=)`), kind: "value", name: 1, where: "top", exp: () => true },
  { re: lineRe(`^[ \\t]*window\\.(${JSID})[ \\t]*=[ \\t]*(?:async[ \\t]+)?function\\b`), kind: "function", name: 1, where: "top", func: true, exp: () => true },
  // class and interface members
  { re: lineRe(`^[ \\t]+${TS_DECOS}${TS_MODS}(get|set)[ \\t]+(#?${JSID})[ \\t]*\\(`), kind: "property", name: 2, where: "member", func: true },
  { re: lineRe(`^[ \\t]+${TS_DECOS}${TS_MODS}\\*?(#?${JSID})[ \\t]*[?!]?[ \\t]*(?:<[^>()\\n]*>)?[ \\t]*\\(`), kind: (m) => (m[1] === "constructor" ? "constructor" : "method"), name: 1, where: "member", func: true },
  { re: lineRe(`^[ \\t]+${TS_DECOS}${TS_MODS}(#?${JSID})[ \\t]*[?!]?[ \\t]*(?::[^=;\\n]*)?(?:=(?![=>])|;|$)`), kind: "field", name: 1, where: "member" },
];

const PY_RULES = [
  { re: lineRe(`^([ \\t]*)(?:async[ \\t]+)?def[ \\t]+(${ID})[ \\t]*[\\[(]`), kind: "function", name: 2, where: "any", func: true },
  { re: lineRe(`^([ \\t]*)class[ \\t]+(${ID})`), kind: "class", name: 2, where: "any", container: true },
  { re: lineRe(`^(${ID})[ \\t]*(?::[^=\\n]+)?=(?!=)`), kind: "value", name: 1, where: "top" },
  { re: lineRe(`^([ \\t]+)(${ID})[ \\t]*(?::[^=\\n]+)?=(?!=)`), kind: "field", name: 2, where: "member" },
  { re: lineRe(`^([ \\t]+)(${ID})[ \\t]*:[ \\t]*[^=\\n]+$`), kind: "field", name: 2, where: "member" },
];

const GO_RULES = [
  { re: lineRe(`^func[ \\t]*(?:\\([ \\t]*(?:${ID}[ \\t]+)?\\*?[ \\t]*(${ID})(?:\\[[^\\]]*\\])?[ \\t]*\\))?[ \\t]*(${ID})[ \\t]*[\\[(]`), kind: (m) => (m[1] ? "method" : "function"), name: 2, where: "top", func: true, recv: 1 },
  { re: lineRe(`^(?:type[ \\t]+|[ \\t]+)(${ID})(?:\\[[^\\]\\n]*\\])?[ \\t]+(struct|interface)[ \\t]*\\{`), kind: (m) => (m[2] === "struct" ? "struct" : "interface"), name: 1, where: "top", container: true, goGroup: "type" },
  { re: lineRe(`^(?:type[ \\t]+|[ \\t]+)(${ID})(?:\\[[^\\]\\n]*\\])?[ \\t]+=?[ \\t]*(?!struct\\b|interface\\b)[\\w*\\[\\]().,{} ]+$`), kind: "type", name: 1, where: "top", goGroup: "type" },
  { re: lineRe(`^(const|var)[ \\t]+(${ID})`), kind: (m) => (m[1] === "const" ? "constant" : "variable"), name: 2, where: "top" },
  { re: lineRe(`^[ \\t]+(${ID})(?:[ \\t]*,[ \\t]*${ID})*[ \\t]*(?:[\\w.*\\[\\]]+[ \\t]*)?(?:=|$)`), kind: "groupValue", name: 1, where: "top", goGroup: "value" },
  // struct fields and interface methods
  { re: lineRe(`^[ \\t]+(${ID})[ \\t]*\\(`), kind: "method", name: 1, where: "member", inKind: "interface" },
  { re: lineRe(`^[ \\t]+(${ID})(?:[ \\t]*,[ \\t]*${ID})*[ \\t]+[*\\[\\]\\w.{}]`), kind: "field", name: 1, where: "member", inKind: "struct" },
];

const RUST_VIS = "(pub(?:[ \\t]*\\([^)\\n]*\\))?[ \\t]+)?";
const RUST_RULES = [
  { re: lineRe(`^[ \\t]*${RUST_VIS}(?:default[ \\t]+)?(?:const[ \\t]+)?(?:async[ \\t]+)?(?:unsafe[ \\t]+)?(?:extern[ \\t]+(?:"[^"\\n]*"[ \\t]+)?)?fn[ \\t]+(${ID})`), kind: "function", name: 2, where: "any", func: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}(struct|union)[ \\t]+(${ID})`), kind: "struct", name: 3, where: "top", container: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}enum[ \\t]+(${ID})`), kind: "enum", name: 2, where: "top", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}(?:unsafe[ \\t]+)?trait[ \\t]+(${ID})`), kind: "trait", name: 2, where: "top", container: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}type[ \\t]+(${ID})`), kind: "type", name: 2, where: "any", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}(?:const|static)[ \\t]+(?:mut[ \\t]+)?(${ID})[ \\t]*:`), kind: "constant", name: 2, where: "any", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}mod[ \\t]+(${ID})[ \\t]*\\{`), kind: "module", name: 2, where: "top", container: true, ns: true, exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*${RUST_VIS}mod[ \\t]+(${ID})[ \\t]*;`), kind: "module", name: 2, where: "top", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(#\\[macro_export\\][ \\t]*)?macro_rules![ \\t]*(${ID})`), kind: "macro", name: 2, where: "top", exp: (m) => !!m[1] },
  { re: lineRe(`^[ \\t]*(?:unsafe[ \\t]+)?impl\\b(?:[ \\t]*<[^{\\n]*?>)?[ \\t]+(?:!?[\\w:]+(?:<[^{\\n]*?>)?[ \\t]+for[ \\t]+)?&?(?:dyn[ \\t]+)?((?:${ID}::)*${ID})`), kind: "impl", name: 1, where: "top", container: true, pseudo: true },
  { re: lineRe(`^[ \\t]+${RUST_VIS}(${ID})[ \\t]*:(?!:)`), kind: "field", name: 2, where: "member", inKind: "struct", exp: (m) => !!m[1] },
];

const JAVA_MODS = "(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp|transient|volatile|sealed|non-sealed)[ \\t]+)*";
const JAVA_RULES = [
  { re: lineRe(`^[ \\t]*(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*(${JAVA_MODS})(class|interface|enum|record|@interface)[ \\t]+(${ID})`), kind: (m) => (m[2] === "interface" || m[2] === "@interface" ? "interface" : m[2] === "enum" ? "enum" : "class"), name: 3, where: "any", container: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*(${JAVA_MODS})(?:<[^>\\n]+>[ \\t]+)?(?!(?:public|protected|private|static|final|abstract|new|return|throw|else)\\b)([\\w<>\\[\\],.?]+(?:[ \\t]*<[^>\\n]*>)?(?:\\[\\])*)[ \\t]+(${ID})[ \\t]*\\(`), kind: "method", name: 3, where: "member", func: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*((?:(?:public|protected|private)[ \\t]+)?)([A-Z]\\w*)[ \\t]*\\(`), kind: "constructor", name: 2, where: "member", func: true, ctor: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(${JAVA_MODS})([\\w<>\\[\\],.?]+(?:[ \\t]*<[^>\\n]*>)?(?:\\[\\])*)[ \\t]+(${ID})[ \\t]*(?:=(?!=)|;)`), kind: (m) => (/\bstatic\b/.test(m[1]) && /\bfinal\b/.test(m[1]) ? "constant" : "field"), name: 3, where: "member", exp: (m) => /\bpublic\b/.test(m[1]) },
];

const KT_MODS = "(?:(?:public|private|internal|protected|open|override|abstract|final|sealed|data|enum|annotation|inner|value|inline|suspend|operator|infix|tailrec|external|actual|expect|const|lateinit|companion)[ \\t]+)*";
const KOTLIN_RULES = [
  { re: lineRe(`^[ \\t]*(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*(${KT_MODS})(class|interface|object)[ \\t]+(${ID})`), kind: (m) => (m[2] === "interface" ? "interface" : /\benum\b/.test(m[1]) ? "enum" : "class"), name: 3, where: "any", container: true, exp: (m) => !/\b(private|internal)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*(${KT_MODS})fun[ \\t]+(?:<[^>\\n]+>[ \\t]+)?(?:[\\w.<>?]+\\.)?(${ID})[ \\t]*\\(`), kind: "function", name: 2, where: "any", func: true, exp: (m) => !/\b(private|internal)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(?:@\\w+(?:\\([^)\\n]*\\))?[ \\t]+)*(${KT_MODS})(val|var)[ \\t]+(?:[\\w.<>?]+\\.)?(${ID})`), kind: (m) => (m[2] === "val" ? "constant" : "variable"), name: 3, where: "any", exp: (m) => !/\b(private|internal)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(${KT_MODS})typealias[ \\t]+(${ID})`), kind: "type", name: 2, where: "top", exp: (m) => !/\bprivate\b/.test(m[1]) },
];

const CS_MODS = "(?:(?:public|private|protected|internal|static|virtual|override|abstract|sealed|async|extern|unsafe|new|partial|readonly|const|volatile|required|file|ref)[ \\t]+)*";
const CSHARP_RULES = [
  { re: lineRe(`^[ \\t]*namespace[ \\t]+([\\w.]+)[ \\t]*(\\{|$)`), kind: "namespace", name: 1, where: "top", container: true, ns: true, exp: () => true },
  { re: lineRe(`^[ \\t]*namespace[ \\t]+([\\w.]+)[ \\t]*;`), kind: "namespace", name: 1, where: "top", exp: () => true },
  { re: lineRe(`^[ \\t]*(?:\\[[^\\]\\n]*\\][ \\t]*)*(${CS_MODS})(class|interface|struct|enum|record(?:[ \\t]+(?:class|struct))?)[ \\t]+(${ID})`), kind: (m) => (m[2] === "interface" ? "interface" : m[2] === "struct" || m[2] === "record struct" ? "struct" : m[2] === "enum" ? "enum" : "class"), name: 3, where: "any", container: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(${CS_MODS})(?!(?:public|private|protected|internal|static|new|return|throw|else|var)\\b)([\\w<>\\[\\],.?()]+(?:[ \\t]*<[^>\\n]*>)?)[ \\t]+(${ID})[ \\t]*(?:<[^>()\\n]*>)?[ \\t]*\\(`), kind: "method", name: 3, where: "member", func: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+((?:(?:public|private|protected|internal|static)[ \\t]+)*)([A-Z]\\w*)[ \\t]*\\(`), kind: "constructor", name: 2, where: "member", func: true, ctor: true, exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(${CS_MODS})([\\w<>\\[\\],.?]+)[ \\t]+(${ID})[ \\t]*(?:\\{|=>)`), kind: "property", name: 3, where: "member", exp: (m) => /\bpublic\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+(${CS_MODS})([\\w<>\\[\\],.?]+)[ \\t]+(${ID})[ \\t]*(?:=(?!=)|;)`), kind: (m) => (/\bconst\b/.test(m[1]) ? "constant" : "field"), name: 3, where: "member", exp: (m) => /\bpublic\b/.test(m[1]) },
];

const SW_MODS = "(?:(?:public|private|fileprivate|internal|open|final|static|class|override|mutating|nonmutating|indirect|lazy|weak|unowned|required|convenience|dynamic|nonisolated|@\\w+(?:\\([^)\\n]*\\))?)[ \\t]+)*";
const SWIFT_RULES = [
  { re: lineRe(`^[ \\t]*(${SW_MODS})(class|struct|enum|protocol|actor)[ \\t]+(${ID})`), kind: (m) => (m[2] === "protocol" ? "interface" : m[2] === "struct" ? "struct" : m[2] === "enum" ? "enum" : "class"), name: 3, where: "any", container: true, exp: (m) => !/\b(private|fileprivate)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(${SW_MODS})extension[ \\t]+((?:${ID}\\.)*${ID})`), kind: "extension", name: 2, where: "top", container: true, pseudo: true },
  { re: lineRe(`^[ \\t]*(${SW_MODS})func[ \\t]+(${ID})`), kind: "function", name: 2, where: "any", func: true, exp: (m) => !/\b(private|fileprivate)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(${SW_MODS})(init)[?!]?[ \\t]*[(<]`), kind: "constructor", name: 2, where: "member", func: true, exp: (m) => !/\b(private|fileprivate)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(${SW_MODS})(let|var)[ \\t]+(${ID})`), kind: (m) => (m[2] === "let" ? "constant" : "variable"), name: 3, where: "any", exp: (m) => !/\b(private|fileprivate)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*(${SW_MODS})typealias[ \\t]+(${ID})`), kind: "type", name: 2, where: "any", exp: (m) => !/\b(private|fileprivate)\b/.test(m[1]) },
];

const DART_KW = "(?!(?:if|for|while|switch|catch|return|assert|super|this|new|throw|await|else|try|do|in|is|as|print)\\b)";
const DART_RULES = [
  { re: lineRe(`^[ \\t]*(?:(?:abstract|base|final|sealed|interface)[ \\t]+)*(class|mixin|enum|extension)[ \\t]+(${ID})`), kind: (m) => (m[1] === "enum" ? "enum" : "class"), name: 2, where: "top", container: true, exp: (m) => !m[2].startsWith("_") },
  { re: lineRe(`^[ \\t]*typedef[ \\t]+(${ID})`), kind: "type", name: 1, where: "top", exp: (m) => !m[1].startsWith("_") },
  { re: lineRe(`^(?:(?:external|static)[ \\t]+)*(?:[\\w<>?,\\[\\]][\\w<>?,\\[\\] ]*?[ \\t]+)?(?:get[ \\t]+)?${DART_KW}(${ID})[ \\t]*(?:<[^>()\\n]*>)?[ \\t]*\\(`), kind: "function", name: 1, where: "top", func: true, exp: (m) => !m[1].startsWith("_") },
  { re: lineRe(`^(?:final|const|var|late)[ \\t]+(?:[\\w<>?,]+[ \\t]+)?(${ID})[ \\t]*=`), kind: "constant", name: 1, where: "top", exp: (m) => !m[1].startsWith("_") },
  { re: lineRe(`^[ \\t]+(?:@\\w+[ \\t]+)*(?:(?:static|external|factory|const)[ \\t]+)*(?:[\\w<>?,\\[\\] ]+?[ \\t]+)?(?:get[ \\t]+|set[ \\t]+)?${DART_KW}(${ID}(?:\\.${ID})?)[ \\t]*(?:<[^>()\\n]*>)?[ \\t]*\\(`), kind: "method", name: 1, where: "member", func: true, dartMember: true, exp: (m) => !m[1].startsWith("_") },
  { re: lineRe(`^[ \\t]+(?:(?:static|final|const|late|var|covariant)[ \\t]+)*(?:[\\w<>?,]+[ \\t]+)?(${ID})[ \\t]*(?:=(?!=)|;)`), kind: "field", name: 1, where: "member", exp: (m) => !m[1].startsWith("_") },
];

const PHP_RULES = [
  { re: lineRe(`^[ \\t]*namespace[ \\t]+([\\w\\\\]+)`), kind: "namespace", name: 1, where: "top", exp: () => true, phpNs: true },
  { re: lineRe(`^[ \\t]*(?:(?:abstract|final|readonly)[ \\t]+)*(class|interface|trait|enum)[ \\t]+(${ID})`), kind: (m) => (m[1] === "interface" ? "interface" : m[1] === "trait" ? "trait" : m[1] === "enum" ? "enum" : "class"), name: 2, where: "top", container: true, exp: () => true },
  { re: lineRe(`^[ \\t]*((?:(?:public|private|protected|static|abstract|final)[ \\t]+)*)function[ \\t]+&?(${ID})`), kind: "function", name: 2, where: "any", func: true, exp: (m) => !/\b(private|protected)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*((?:(?:public|private|protected|final)[ \\t]+)*)const[ \\t]+(${ID})`), kind: "constant", name: 2, where: "any", exp: (m) => !/\b(private|protected)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]+((?:(?:public|private|protected|static|readonly|var)[ \\t]+)+)(?:\\??[\\w\\\\|]+[ \\t]+)?\\$(${ID})`), kind: "property", name: 2, where: "member", exp: (m) => !/\b(private|protected)\b/.test(m[1]) },
  { re: lineRe(`^[ \\t]*define[ \\t]*\\([ \\t]*['"](${ID})['"]`), kind: "constant", name: 1, where: "top", exp: () => true },
];

const RUBY_RULES = [
  { re: lineRe(`^([ \\t]*)class[ \\t]+((?:[A-Z]\\w*::)*([A-Z]\\w*))`), kind: "class", name: 3, where: "any", container: true, exp: () => true },
  { re: lineRe(`^([ \\t]*)module[ \\t]+((?:[A-Z]\\w*::)*([A-Z]\\w*))`), kind: "module", name: 3, where: "any", container: true, ns: true, exp: () => true },
  { re: lineRe(`^([ \\t]*)def[ \\t]+(self\\.)?(${ID}[?!=]?)`), kind: "function", name: 3, where: "any", func: true, exp: () => true },
  { re: lineRe(`^([ \\t]*)([A-Z][A-Z0-9_]*)[ \\t]*=(?!=)`), kind: "constant", name: 2, where: "any", exp: () => true },
];

const C_KW = "(?!(?:if|while|for|switch|return|else|do|case|sizeof|typedef|catch|new|delete|throw|using|namespace|template|static_assert|defined|alignof|decltype)\\b)";
const C_RULES = [
  { re: lineRe(`^[ \\t]*(?:template[ \\t]*<[^>\\n]*>[ \\t]*)?(?:typedef[ \\t]+)?(class|struct|union)[ \\t]+(?:\\w+[ \\t]+)*?(${ID})[ \\t]*(?:final[ \\t]*)?(?::[^;{\\n]*)?\\{?[ \\t]*$`), kind: (m) => (m[1] === "class" ? "class" : "struct"), name: 2, where: "any", container: true, needsBody: true, exp: () => true },
  { re: lineRe(`^[ \\t]*(?:typedef[ \\t]+)?enum[ \\t]+(?:class[ \\t]+|struct[ \\t]+)?(${ID})`), kind: "enum", name: 1, where: "any", needsBody: true, exp: () => true },
  { re: lineRe(`^[ \\t]*namespace[ \\t]+(${ID}(?:::${ID})*)[ \\t]*\\{?[ \\t]*$`), kind: "namespace", name: 1, where: "top", container: true, ns: true, exp: () => true },
  { re: lineRe(`^[ \\t]*typedef[ \\t]+[^;{}\\n]*?\\b(${ID})[ \\t]*;`), kind: "type", name: 1, where: "top", exp: () => true },
  { re: lineRe(`^\\}[ \\t]*(${ID})[ \\t]*;`), kind: "type", name: 1, where: "top", exp: () => true },
  { re: lineRe(`^[ \\t]*using[ \\t]+(${ID})[ \\t]*=`), kind: "type", name: 1, where: "any", exp: () => true },
  { re: lineRe(`^[ \\t]*#[ \\t]*define[ \\t]+(${ID})`), kind: "macro", name: 1, where: "top", macro: true, exp: () => true },
  { re: lineRe(`^(static[ \\t]+)?${C_KW}(?:(?:inline|extern|virtual|constexpr|explicit|unsigned|signed|const|struct|enum|friend)[ \\t]+)*(?:[\\w:<>,*&~]+[ \\t*&]+)+((?:${ID}::)*~?${ID}|operator[^\\s(]*)[ \\t]*\\(`), kind: "function", name: 2, where: "top", func: true, cfunc: true, exp: (m) => !m[1] },
  { re: lineRe(`^((?:${ID}::)+~?${ID})[ \\t]*\\(`), kind: "function", name: 1, where: "top", func: true, cfunc: true, exp: () => true },
  { re: lineRe(`^[ \\t]+${C_KW}(?:(?:virtual|static|inline|explicit|constexpr|friend|const|unsigned|signed)[ \\t]+)*(?:[\\w:<>,*&~]+[ \\t*&]+)?(~?${ID}|operator[^\\s(]*)[ \\t]*\\(`), kind: "method", name: 1, where: "member", func: true, cmember: true },
  { re: lineRe(`^[ \\t]+(?:(?:static|const|mutable|constexpr|unsigned|signed|inline)[ \\t]+)*${C_KW}[\\w:<>,]+[ \\t*&]+(${ID})[ \\t]*(?:\\[[^\\]\\n]*\\])?[ \\t]*(?:=[^;\\n]*|\\{[^}\\n]*\\})?;`), kind: "field", name: 1, where: "member" },
];

/** language id → rules */
export const RULES = Object.freeze({
  typescript: JS_RULES, tsx: JS_RULES, javascript: JS_RULES,
  python: PY_RULES, go: GO_RULES, rust: RUST_RULES, java: JAVA_RULES, kotlin: KOTLIN_RULES,
  c_sharp: CSHARP_RULES, swift: SWIFT_RULES, dart: DART_RULES, php: PHP_RULES, ruby: RUBY_RULES,
  c: C_RULES, cpp: C_RULES,
});

/** Brace-bodied languages; Python bodies are by indentation, Ruby's end with `end`. */
export const BODY = Object.freeze({ python: "indent", ruby: "end" });

const words = (s) => new Set(s.split(/\s+/).filter(Boolean));
const JS_KW = words(`break case catch class const continue debugger default delete do else export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static enum await implements package protected interface private public as async from of get set type declare readonly abstract keyof infer is namespace module unique never unknown any boolean number string symbol object undefined bigint satisfies override accessor asserts constructor require`);
/**
 * Words that are never references (§3.2 "a keyword stoplist per language"). Built-in type names
 * are included where the language has them: they have no definition in a project, and leaving
 * them out keeps the per-file name cap for names that might.
 */
export const KEYWORDS = Object.freeze({
  typescript: JS_KW, tsx: JS_KW, javascript: JS_KW,
  python: words("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self cls print len str int float bool list dict set tuple object type isinstance range super match case"),
  go: words("break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota bool byte rune string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 error any make new len cap append panic recover copy delete close"),
  rust: words("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Some None Result Ok Err Box"),
  java: words("abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record yield String Object Integer Long Boolean Override"),
  kotlin: words("as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg it Int Long String Boolean Unit Any Nothing"),
  c_sharp: words("abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await get set value nameof dynamic record init where yield partial"),
  swift: words("associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch false is nil super self Self throw throws true try await async some any Int String Bool Double Float Void"),
  dart: words("abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield int double String bool num List Map Set Future Stream Object"),
  php: words("abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield true false self parent this int string bool float mixed void never"),
  ruby: words("BEGIN END alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative attr_accessor attr_reader attr_writer private protected public puts lambda proc raise new"),
  c: words("auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while NULL true false bool size_t"),
  cpp: words("alignas alignof and asm auto bool break case catch char class const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not nullptr operator or private protected public register reinterpret_cast return short signed sizeof static static_assert static_cast struct switch template this throw true try typedef typeid typename union unsigned using virtual void volatile while override final std string vector size_t NULL"),
});
