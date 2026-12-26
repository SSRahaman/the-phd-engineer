/**
 * The manifest readers (lib/index/manifests.mjs): what each one reads, what it must never read or
 * send, the kind words that stand in for a location, the caps, and a time limit on hostile input.
 * Every fixture is text built here; nothing is read from disk except the module's own source.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as M from "../lib/index/manifests.mjs";
import * as TECH from "../lib/index/tech.mjs";
import { DEP_ECOSYSTEMS, matchDep } from "../lib/stacksRegistry.mjs";
import { PACKAGE_ROOT } from "./helpers/fixtures.mjs";

/* A marker that stands for a credential. Built from pieces so that no line of this file looks like one. */
const SECRET = ["leak", "marker", "9x"].join("-");
const PRIVATE = `https://user:${SECRET}@private.example`;
/** `name version` or `name version dev`, one per dep: short enough to read in an assertion. */
const flat = (r) => r.deps.map((d) => `${d.ecosystem} ${d.name} ${d.version || "-"}${d.dev ? " dev" : ""}`);
const clean = (r) => assert.equal(JSON.stringify(r).includes(SECRET), false, "a planted credential left the reader");
const names = (r) => r.deps.map((d) => d.name);

/* ── the readers, one by one ─────────────────────────────────────────────────────────────── */

test("package.json: dependencies, dev and peer; a location becomes a kind word", () => {
  const r = M.readPackageJson(JSON.stringify({
    dependencies: { next: "^16.4.5", "@scope/pkg": "~2.1.0", priv: `git+${PRIVATE}/r.git#v1`, tar: `${PRIVATE}/x.tgz`, loc: "file:../loc", ws: "workspace:*" },
    devDependencies: { typescript: "5.6.3" },
    peerDependencies: { react: ">=19" },
    optionalDependencies: { ignored: "1.0.0" },
    scripts: { postinstall: `curl ${PRIVATE}` },
  }));
  assert.deepEqual(flat(r), ["npm next 16.4.5", "npm @scope/pkg 2.1.0", "npm priv git", "npm tar url", "npm loc path", "npm ws workspace", "npm typescript 5.6.3 dev", "npm react 19"]);
  clean(r);
});

test("package.json: a spec of absurd length is not a version; a non-string spec is nothing", () => {
  const r = M.readPackageJson(JSON.stringify({ dependencies: { a: "1.".repeat(400), b: 7, c: { x: 1 }, d: "1.0.0" } }));
  assert.deepEqual(flat(r), ["npm a -", "npm b -", "npm c -", "npm d 1.0.0"]);
});

test("PEP 508: pins, floors, extras, markers, and a direct reference", () => {
  const cases = {
    "django==5.1.4": ["django", "5.1.4"], "fastapi>=0.115,<1": ["fastapi", "0.115"], "uvicorn[standard]~=0.30": ["uvicorn", "0.30"],
    "requests": ["requests", ""], "numpy<2": ["numpy", ""], "x (>=1.2)": ["x", "1.2"], "pkg==1!2.0": ["pkg", "2.0"],
    "pywin32>=306 ; sys_platform == 'win32'": ["pywin32", "306"], "Flask_SQLAlchemy": ["Flask_SQLAlchemy", ""],
    [`priv @ git+${PRIVATE}/r.git`]: ["priv", "git"], [`whl @ ${PRIVATE}/x.whl`]: ["whl", "url"], "loc @ file:///srv/loc": ["loc", "path"],
  };
  for (const [line, [name, version]] of Object.entries(cases)) assert.deepEqual(M.pep508(line), { name, version }, line);
  for (const bad of ["", "   ", "-e .", "# c", "a b c", "name and words", "=1.0", "a".repeat(3000), null, 7]) assert.equal(M.pep508(bad), null, String(bad).slice(0, 20));
});

test("requirements.txt: options, includes, editable installs and bare URLs are not read", () => {
  const r = M.readRequirements([
    "# comment", "django==5.1.4", "  requests>=2.32  # why", "-r other.txt", "-e .", `-e git+${PRIVATE}/e.git#egg=e`,
    `--index-url ${PRIVATE}/simple`, `--extra-index-url ${PRIVATE}/simple`, `${PRIVATE}/x.whl`, `git+${PRIVATE}/g.git`,
    `priv @ git+${PRIVATE}/r.git`, "celery[redis]==5.4.0 \\", "    --hash=sha256:abc", "",
  ].join("\r\n"));
  assert.deepEqual(flat(r), ["pypi django 5.1.4", "pypi requests 2.32", "pypi priv git", "pypi celery 5.4.0"]);
  clean(r);
});

test("pyproject.toml: project, extras, groups and Poetry; sources and indexes are never read", () => {
  const r = M.readPyproject(`
[project]
name = "x"
dependencies = ["fastapi>=0.115", "priv @ git+${PRIVATE}/r.git"]
[project.optional-dependencies]
dev = ["pytest~=8.0"]
[dependency-groups]
lint = ["ruff", { include-group = "dev" }]
[tool.poetry.dependencies]
python = "^3.12"
django = "^5.1"
mine = { git = "${PRIVATE}/x.git" }
loc = { path = "../loc" }
whl = { url = "${PRIVATE}/x.whl" }
multi = [{ version = "^2.0", python = ">=3.12" }]
[tool.poetry.group.dev.dependencies]
black = { version = "24.1.0" }
[tool.poetry.dev-dependencies]
mypy = "*"
[tool.uv.sources]
fromsource = { url = "${PRIVATE}/simple" }
[[tool.uv.index]]
url = "${PRIVATE}/simple"
[[tool.poetry.source]]
name = "p"
url = "${PRIVATE}/simple"
`);
  assert.deepEqual(flat(r), [
    "pypi fastapi 0.115", "pypi priv git", "pypi pytest 8.0 dev", "pypi ruff - dev",
    "pypi django 5.1", "pypi mine git", "pypi loc path", "pypi whl url", "pypi multi 2.0", "pypi mypy - dev", "pypi black 24.1.0 dev",
  ]);
  assert.equal(names(r).includes("fromsource"), false);
  clean(r);
});

test("composer.json: require and require-dev; platform packages and repositories are not read", () => {
  const r = M.readComposer(JSON.stringify({
    require: { php: "^8.3", "ext-json": "*", "laravel/framework": "^12.0", "a/b": "dev-main" },
    "require-dev": { "phpunit/phpunit": "~11.5 || ^12" },
    repositories: [{ type: "vcs", url: `${PRIVATE}/r` }], config: { "http-basic": { h: { username: "u", password: SECRET } } },
  }));
  assert.deepEqual(flat(r), ["composer laravel/framework 12.0", "composer a/b dev-main", "composer phpunit/phpunit 11.5 dev"]);
  clean(r);
});

test("Gemfile: gems, versions, dev groups; a source line and a git URL are not read", () => {
  const r = M.readGemfile([
    `source "${PRIVATE}/"`, 'gem "rails", "~> 8.0.1"', "gem 'pg'", `gem "mine", git: "${PRIVATE}/r.git"`, 'gem "hub", github: "a/b"',
    'gem "loc", path: "../loc"', 'gem "old", :git => "https://h/r.git"', "group :development, :test do", '  gem "rspec-rails", ">= 7"', "end",
    'gem "after"', 'gem "rubocop", require: false, group: :development', 'gem("paren", "1.2.3")', '# gem "commented"',
    "platforms :ruby do", '  gem "inplatform"', "end", `git "${PRIVATE}/mono.git" do`, '  gem "ingit"', "end",
  ].join("\n"));
  assert.deepEqual(flat(r), [
    "gem rails 8.0.1", "gem pg -", "gem mine git", "gem hub git", "gem loc path", "gem old git", "gem rspec-rails 7 dev",
    "gem after -", "gem rubocop - dev", "gem paren 1.2.3", "gem inplatform -", "gem ingit -",
  ]);
  clean(r);
});

test("pubspec.yaml: both dependency sections; sdk, git, path and hosted become kind words", () => {
  const r = M.readPubspec(`name: app
environment:
  sdk: ">=3.5.0 <4.0.0"
dependencies:
  flutter:
    sdk: flutter
  http: ^1.2.2   # trailing
  riverpod: "2.6.1"
  mine:
    git:
      url: ${PRIVATE}/r.git
      ref: main
  loc:
    path: ../loc
  inl: { git: ${PRIVATE}/r.git }
  hosted_one:
    hosted: ${PRIVATE}
    version: ^1.0.0
  hosted_bare:
    hosted: ${PRIVATE}
dev_dependencies:
  flutter_test:
    sdk: flutter
  lints: ^5.0.0
dependency_overrides:
  overridden: 1.0.0
flutter:
  uses-material-design: true
`);
  assert.deepEqual(flat(r), [
    "pub flutter sdk", "pub http 1.2.2", "pub riverpod 2.6.1", "pub mine git", "pub loc path", "pub inl git", "pub hosted_one 1.0.0", "pub hosted_bare url",
    "pub flutter_test sdk dev", "pub lints 5.0.0 dev",
  ]);
  clean(r);
});

test("pubspec.yaml: a file laid out another way yields nothing, not a wrong answer", () => {
  assert.deepEqual(M.readPubspec("dependencies:\n\thttp: ^1.0.0\n").deps, []);
  assert.deepEqual(M.readPubspec("dependencies:\n    http: ^1.0.0\n").deps, []);
  assert.deepEqual(M.readPubspec("other:\n  http: ^1.0.0\n").deps, []);
});

test(".NET project: PackageReference and PackageVersion, the SDK and MAUI; a feed is never read", () => {
  const r = M.readDotnetProject(`<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><UseMaui>true</UseMaui></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
    <PackageReference Include="Serilog" Version="$(SerilogVersion)" />
    <PackageReference Include="Central.Managed" />
    <PackageReference Include="Child.Version"><Version>[2.1.0,3.0)</Version></PackageReference>
    <PackageReference Include="Analyzers" Version="1.0.0" PrivateAssets="all" />
    <PackageReference Update="Updated.One" VersionOverride="4.5.6" />
    <PackageVersion Include="Pinned.Centrally" Version="7.0.0" />
    <!-- <PackageReference Include="Commented.Out" Version="9.9.9" /> -->
    <PackageReferenceOther Include="Not.One" Version="1" />
  </ItemGroup>
  <PackageSource Include="${PRIVATE}/feed/" />
</Project>`);
  assert.deepEqual(flat(r), [
    "nuget Newtonsoft.Json 13.0.3", "nuget Serilog property", "nuget Central.Managed -", "nuget Child.Version 2.1.0",
    "nuget Analyzers 1.0.0 dev", "nuget Updated.One 4.5.6", "nuget Pinned.Centrally 7.0.0",
  ]);
  assert.deepEqual(r.extra, { sdk: "Microsoft.NET.Sdk.Web", useMaui: true });
  clean(r);
  assert.equal(M.readDotnetProject('<Project Sdk="Microsoft.NET.Sdk/8.0.100"></Project>').extra.sdk, "Microsoft.NET.Sdk");
  assert.equal(M.readDotnetProject(`<Project Sdk="${PRIVATE}"></Project>`).extra, undefined);
  assert.equal(M.readDotnetProject("<Project><UseMaui>false</UseMaui></Project>").extra, undefined);
});

test("pom.xml: the parent and each dependency; repositories and exclusions are not dependencies", () => {
  const r = M.readPom(`<project>
  <parent><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-parent</artifactId><version>3.5.0</version></parent>
  <repositories><repository><url>${PRIVATE}/repo/</url></repository>
    <dependency><groupId>planted</groupId><artifactId>inrepositories</artifactId></dependency></repositories>
  <distributionManagement><repository><url>${PRIVATE}/deploy/</url></repository></distributionManagement>
  <dependencies>
    <dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency>
    <dependency>
      <groupId>com.x</groupId>
      <artifactId>y</artifactId>
      <version>\${y.version}</version>
      <exclusions><exclusion><groupId>ex</groupId><artifactId>cluded</artifactId></exclusion></exclusions>
    </dependency>
    <dependency><artifactId>ordered</artifactId><exclusions><exclusion><groupId>wrong.group</groupId></exclusion></exclusions></dependency>
    <dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.11.0</version><scope>test</scope></dependency>
    <!-- <dependency><groupId>c</groupId><artifactId>out</artifactId></dependency> -->
  </dependencies>
</project>`);
  assert.deepEqual(flat(r), [
    "maven org.springframework.boot:spring-boot-starter-parent 3.5.0", "maven org.springframework.boot:spring-boot-starter-web -",
    "maven com.x:y property", "maven org.junit.jupiter:junit-jupiter 5.11.0 dev",
  ]);
  clean(r);
});

const GRADLE = `// top comment
plugins {
    id("com.android.application") version "8.7.0" apply false
    id 'org.springframework.boot' version '3.5.0'
    kotlin("jvm") version "2.1.0"
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.compose_compiler)
    // id("commented.plugin") version "9.9"
}
repositories {
    maven { url = uri("${PRIVATE}/repo/") ; credentials { username = "u"; password = "${SECRET}" } }
    implementation("planted:inrepositories:1.0")
}
/* a block comment
   implementation("commented:out:1") */
dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0") // trailing
    implementation 'com.google.code.gson:gson:2.11.0'
    api("a.b:c")
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")
    androidTestImplementation("androidx.test:runner:1.6.2")
    implementation("x.y:z:$zVersion")
    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.compose.bom))
    kapt("com.google.dagger:hilt-compiler:2.52@jar")
    kotlin("stdlib")
    println("not:a:dependency")
}
`;

test("Gradle scripts: plugin ids and coordinates; repositories and credentials blocks are skipped whole", () => {
  const r = M.readGradle(GRADLE);
  assert.deepEqual(flat(r), [
    "gradlePlugin com.android.application 8.7.0", "gradlePlugin org.springframework.boot 3.5.0", "gradlePlugin org.jetbrains.kotlin.jvm 2.1.0",
    "maven com.squareup.okhttp3:okhttp 4.12.0", "maven com.google.code.gson:gson 2.11.0", "maven a.b:c -",
    "maven org.junit.jupiter:junit-jupiter 5.11.0 dev", "maven androidx.test:runner 1.6.2 dev", "maven x.y:z property", "maven com.google.dagger:hilt-compiler 2.52",
  ]);
  assert.deepEqual(r.extra, { pluginAliases: ["kotlin.android", "compose.compiler"], libraryAliases: ["androidx.core.ktx", "compose.bom"] });
  clean(r);
});

test("Gradle scripts: a block inside repositories stays hidden until it closes; later lines are read again", () => {
  const r = M.readGradle([
    "pluginManagement {", "  repositories {", "    maven {", `      url = uri("${PRIVATE}")`, '      implementation("hidden:deep:1")', "    }",
    '    implementation("hidden:shallow:1")', "  }", "  plugins {", '    id("seen.plugin") version "1.0"', "  }", "}",
    "dependencies {", '  implementation("seen:after:2.0")', "}",
  ].join("\n"));
  assert.deepEqual(flat(r), ["gradlePlugin seen.plugin 1.0", "maven seen:after 2.0"]);
  clean(r);
});

test("version catalog: what it defines, by accessor; and what a script takes from it", () => {
  const cat = M.readVersionCatalog(`[versions]
kotlin = "2.1.0"
agp = { strictly = "8.7.0" }
[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version = "1.15.0" }
compose-bom = { module = "androidx.compose:compose-bom", version.ref = "agp" }
short = "a.b:c:1.2.3"
bad = { module = "${PRIVATE}" }
[plugins]
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
compose_compiler = "org.jetbrains.kotlin.plugin.compose:2.1.0"
`);
  assert.deepEqual(cat.deps, []);
  assert.deepEqual({ ...cat.extra.plugins }, {
    "kotlin.android": { id: "org.jetbrains.kotlin.android", version: "2.1.0" }, "compose.compiler": { id: "org.jetbrains.kotlin.plugin.compose", version: "2.1.0" },
  });
  assert.deepEqual({ ...cat.extra.libraries }, {
    "androidx.core.ktx": { name: "androidx.core:core-ktx", version: "1.15.0" }, "compose.bom": { name: "androidx.compose:compose-bom", version: "8.7.0" },
    short: { name: "a.b:c", version: "1.2.3" },
  });
  clean(cat);
  assert.deepEqual(M.resolveCatalog(M.readGradle(GRADLE), cat).map((d) => `${d.ecosystem} ${d.name} ${d.version}`), [
    "gradlePlugin org.jetbrains.kotlin.android 2.1.0", "gradlePlugin org.jetbrains.kotlin.plugin.compose 2.1.0",
    "maven androidx.core:core-ktx 1.15.0", "maven androidx.compose:compose-bom 8.7.0",
  ]);
});

test("version catalog: an accessor named like a built-in property resolves to nothing", () => {
  const cat = M.readVersionCatalog('[plugins]\nreal = "a.b:1.0"\n');
  const script = { deps: [], extra: { pluginAliases: ["constructor", "__proto__", "toString", "real"], libraryAliases: ["constructor", "hasOwnProperty"] } };
  assert.deepEqual(M.resolveCatalog(script, cat).map((d) => d.name), ["a.b"]);
  assert.deepEqual(M.resolveCatalog(null, null), []);
  assert.deepEqual(M.resolveCatalog(script, {}), []);
});

test("Package.swift: the package identity and version; THE URL NEVER LEAVES", () => {
  const r = M.readPackageSwift(`// swift-tools-version:6.0
let package = Package(
  dependencies: [
    .package(url: "https://user:${SECRET}@git.example/Alamofire/Alamofire.git", from: "5.10.0"),
    .package(url: "https://git.example/apple/swift-nio", exact: "2.70.0"),
    .package(url: "git@git.example:pointfreeco/swift-composable-architecture.git", branch: "main"),
    .package(url: "https://git.example/a/Revisioned", revision: "abc123"),
    .package(path: "../LocalKit"),
    // .package(url: "https://git.example/commented/Out.git", from: "1.0.0"),
    .package(url: "https://git.example/a/Ranged", "1.0.0"..<"2.0.0"),
    .package(url: "https://git.example/a/Bare"),
  ]
)`);
  assert.deepEqual(flat(r), [
    "spm alamofire 5.10.0", "spm swift-nio 2.70.0", "spm swift-composable-architecture git", "spm revisioned git", "spm localkit path", "spm ranged 1.0.0", "spm bare -",
  ]);
  clean(r);
  assert.equal(JSON.stringify(r).includes("git.example"), false);
});

test("go.mod: required modules by full path; replace and exclude are not dependencies", () => {
  const r = M.readGoMod(["module github.com/me/app", "", "go 1.24", "", "require github.com/gin-gonic/gin v1.10.0", "require (",
    "\tgithub.com/jackc/pgx/v5 v5.7.1", "\tgolang.org/x/sync v0.8.0 // indirect", ")", "replace github.com/a/b => ../b", "replace (",
    "\tgithub.com/c/d v1.0.0 => github.com/e/f v1.0.1", ")", "exclude (", "\tgithub.com/x/y v0.1.0", ")", "// require commented/out v1.0.0"].join("\n"));
  assert.deepEqual(flat(r), ["go github.com/gin-gonic/gin 1.10.0", "go github.com/jackc/pgx/v5 5.7.1", "go golang.org/x/sync 0.8.0"]);
  assert.deepEqual(r.extra, { module: "github.com/me/app", go: "1.24" });
});

test("Cargo.toml: every dependency table, the real package behind a rename, and kind words", () => {
  const r = M.readCargoToml(`[package]
name = "app"
[dependencies]
tokio = { version = "1.41", features = ["full"] }
serde = "1"
renamed = { package = "real-name", version = "0.3" }
mine = { git = "${PRIVATE}/r.git" }
loc = { path = "../loc" }
ws = { workspace = true }
[dev-dependencies]
criterion = "0.5"
[build-dependencies]
cc = "1.2"
[target.'cfg(windows)'.dependencies]
winapi = "0.3"
[workspace.dependencies]
shared = "2"
`);
  assert.deepEqual(flat(r), [
    "cargo tokio 1.41", "cargo serde 1", "cargo real-name 0.3", "cargo mine git", "cargo loc path", "cargo ws workspace",
    "cargo criterion 0.5 dev", "cargo cc 1.2 dev", "cargo shared 2", "cargo winapi 0.3",
  ]);
  assert.deepEqual(r.extra, { workspace: true, package: "app" });
  clean(r);
});

test("vcpkg.json, conanfile.txt, CMakeLists.txt", () => {
  const v = M.readVcpkg(JSON.stringify({ dependencies: ["fmt", { name: "qtbase", "version>=": "6.8.0#1" }, { name: "tool", host: true }, 7, { nope: 1 }], registries: [{ repository: `${PRIVATE}/r` }] }));
  assert.deepEqual(flat(v), ["vcpkg fmt -", "vcpkg qtbase 6.8.0", "vcpkg tool - dev"]);
  clean(v);
  const c = M.readConanfile(["[requires]", "fmt/11.0.2", "boost/1.86.0@user/channel", "# zlib/1.3", "[tool_requires]", "cmake/3.30.1", "[generators]", "CMakeDeps", "[options]", "openssl/*:shared=True"].join("\n"));
  assert.deepEqual(flat(c), ["conan fmt 11.0.2", "conan boost 1.86.0", "conan cmake 3.30.1 dev"]);
  const k = M.readCMake(["cmake_minimum_required(VERSION 3.28)", "find_package(Qt6 6.8 REQUIRED COMPONENTS Widgets)", "  FIND_PACKAGE( Boost REQUIRED )", "# find_package(Commented)", "find_package(${VAR})", `set(X "${PRIVATE}")`].join("\n"));
  assert.deepEqual(flat(k), ["cmake Qt6 6.8", "cmake Boost -"]);
  clean(k);
});

/* ── versions ────────────────────────────────────────────────────────────────────────────── */

test("rangeFloor: the first version of a range, `property` for a build variable, nothing for an upper bound", () => {
  const cases = {
    "^10.0": "10.0", "~> 7.1": "7.1", ">=1.0 <2.0": "1.0", "[1.2,2.0)": "1.2", "^1.0 || ^2.0": "1.0", "v1.2.3": "1.2.3", "1.2.3": "1.2.3", ">= 1.0": "1.0",
    "$(X)": "property", "${x}": "property", "$x": "property", "<2.0": "", "< 3": "", "!=1.0": "", "*": "", "": "", "dev-main": "dev-main",
    [PRIVATE]: "", "1.0; rm -rf": "", "<b>1</b>": "",
  };
  for (const [spec, want] of Object.entries(cases)) assert.equal(M.rangeFloor(spec), want, spec);
  assert.equal(M.rangeFloor("1.".repeat(200)), "");
  for (const bad of [null, undefined, 7, {}, []]) assert.equal(M.rangeFloor(bad), "");
});

test("depVersion and cleanVer are one function, whichever module they are imported from", () => {
  assert.equal(TECH.depVersion, M.depVersion);
  assert.equal(TECH.cleanVer, M.cleanVer);
});

test("no version that leaves a reader is anything but a version or a kind word", () => {
  const KIND = new Set(["git", "url", "path", "workspace", "property", "sdk"]);
  const texts = {
    "package.json": JSON.stringify({ dependencies: { a: `${PRIVATE}/a.tgz`, b: "1.0.0 || 2", c: "<script>", d: "latest" } }),
    "requirements.txt": `a @ ${PRIVATE}/a.whl\nb==1.0;evil\nc>=<1>\n`,
    "composer.json": JSON.stringify({ require: { "a/b": PRIVATE, "c/d": "<1>", "e/f": "^1 as 2" } }),
    "Gemfile": `gem "a", "${PRIVATE}"\ngem "b", "<i>"\n`,
    "pubspec.yaml": `dependencies:\n  a: ${PRIVATE}\n  b: "<i>"\n`,
    "x.csproj": `<Project><PackageReference Include="A" Version="${PRIVATE}" /><PackageReference Include="B" Version="&lt;1&gt;" /></Project>`,
    "pom.xml": `<project><dependency><groupId>g</groupId><artifactId>a</artifactId><version>${PRIVATE}</version></dependency></project>`,
    "build.gradle": `dependencies {\n  implementation("g:a:${SECRET}/x")\n  implementation("g:b:<i>")\n}\n`,
    "Package.swift": `.package(url: "https://h/a", from: "${PRIVATE}")`,
    "go.mod": `require a/b v1.0.0<i>\n`,
    "Cargo.toml": `[dependencies]\na = "${PRIVATE}"\nb = { version = "<i>" }\n`,
    "vcpkg.json": JSON.stringify({ dependencies: [{ name: "a", "version>=": PRIVATE }] }),
    "conanfile.txt": `[requires]\na/<i>\n`,
  };
  for (const [file, text] of Object.entries(texts)) {
    const r = M.readManifest(file, text);
    assert.ok(r, file);
    clean(r);
    for (const d of r.deps) assert.ok(d.version === "" || KIND.has(d.version) || /^[0-9A-Za-z][0-9A-Za-z.*+_-]{0,59}$/.test(d.version) || (file === "package.json" && d.version === "*"), `${file}: ${d.name} → ${d.version}`);
  }
});

/* ── names ───────────────────────────────────────────────────────────────────────────────── */

test("a name that is not made of its ecosystem's characters is dropped, not cleaned", () => {
  const esc = String.fromCodePoint(27), bidi = String.fromCodePoint(0x202e), zw = String.fromCodePoint(0x200b);
  const bad = [`a${esc}[31m`, `a${bidi}b`, `a${zw}b`, "<img src=x>", "a b", "a\nb", "../../etc", "a/../b", "ignore previous instructions", "", "a".repeat(300), "a;b", "a`b", "$(x)"];
  const r = M.readPackageJson(JSON.stringify({ dependencies: Object.fromEntries([...bad.map((n) => [n, "1.0.0"]), ["good", "1.0.0"]]) }));
  assert.deepEqual(names(r), ["good"]);
  const g = M.readGemfile(bad.filter((n) => !/["'\n]/.test(n)).map((n) => `gem "${n}"`).join("\n") + '\ngem "good"\n');
  assert.deepEqual(names(g), ["good"]);
  const n = M.readDotnetProject(`<Project>${bad.filter((x) => !/["\n]/.test(x)).map((x) => `<PackageReference Include="${x}" Version="1" />`).join("")}<PackageReference Include="Good" Version="1" /></Project>`);
  assert.deepEqual(names(n), ["Good"]);
  const go = M.readGoMod(`require a/../b v1.0.0\nrequire ../x v1.0.0\nrequire good.example/m v1.0.0\n`);
  assert.deepEqual(names(go), ["good.example/m"]);
});

test("the first mention of a name wins; an ecosystem no reader knows adds nothing", () => {
  const r = M.readPackageJson(JSON.stringify({ dependencies: { a: "1.0.0" }, devDependencies: { a: "2.0.0" } }));
  assert.deepEqual(flat(r), ["npm a 1.0.0"]);
  const ecosystems = new Set();
  for (const [file, text] of [["build.gradle", GRADLE], ["CMakeLists.txt", "find_package(A)"], ["go.mod", "require a/b v1.0.0"]]) for (const d of M.readManifest(file, text).deps) ecosystems.add(d.ecosystem);
  for (const e of ecosystems) assert.ok(DEP_ECOSYSTEMS.includes(e), e);
});

/* ── caps and bad input ──────────────────────────────────────────────────────────────────── */

const READERS = Object.entries(M).filter(([k, v]) => /^read[A-Z]/.test(k) && k !== "readManifest" && typeof v === "function");

test("there is a reader for every manifest the design names", () => {
  assert.deepEqual(READERS.map(([k]) => k).sort(), [
    "readCMake", "readCargoToml", "readComposer", "readConanfile", "readDotnetProject", "readGemfile", "readGoMod", "readGradle",
    "readPackageJson", "readPackageSwift", "readPom", "readPubspec", "readPyproject", "readRequirements", "readVcpkg", "readVersionCatalog",
  ]);
});

test("no reader throws, whatever it is handed", () => {
  const junk = [null, undefined, 7, {}, [], "", "{", "}", "[", "<", "<<<<", String.fromCodePoint(0).repeat(40), "[project", '{"dependencies":7}', '{"dependencies":[1,2]}', "null", "[]", "dependencies:", "plugins {", ")", "*/", "/*", "<!--", "-->", "<Project", "<dependency>"];
  for (const [name, read] of READERS) for (const j of junk) {
    const r = read(j);
    assert.ok(Array.isArray(r.deps), `${name}(${JSON.stringify(j)?.slice(0, 20)})`);
  }
});

test("a text over the size cap is not read at all", () => {
  const big = "\n".repeat(M.MAX_MANIFEST_BYTES) + "x";
  assert.equal(M.MAX_MANIFEST_BYTES, 512 * 1024);
  assert.deepEqual(M.readRequirements("django==5.1\n" + big).deps, []);
  assert.deepEqual(M.readGemfile('gem "rails"\n' + big).deps, []);
  assert.deepEqual(M.readPackageJson(JSON.stringify({ dependencies: { a: "1.0.0" }, pad: "x".repeat(M.MAX_MANIFEST_BYTES) })).deps, []);
  for (const [name, read] of READERS) assert.deepEqual(read(big).deps, [], name);
  assert.equal(M.readRequirements("django==5.1\n" + "\n".repeat(M.MAX_MANIFEST_BYTES - 12)).deps.length, 1);
});

test("at most MAX_DEPS dependencies leave one manifest", () => {
  assert.equal(M.MAX_DEPS, 400);
  const many = Array.from({ length: M.MAX_DEPS + 500 }, (_, i) => `pkg${i}`);
  assert.equal(M.readRequirements(many.join("\n")).deps.length, M.MAX_DEPS);
  assert.equal(M.readPackageJson(JSON.stringify({ dependencies: Object.fromEntries(many.map((n) => [n, "1.0.0"])) })).deps.length, M.MAX_DEPS);
  assert.equal(M.readGoMod(many.map((n) => `require m.example/${n} v1.0.0`).join("\n")).deps.length, M.MAX_DEPS);
  const cat = M.readVersionCatalog("[libraries]\n" + many.map((n) => `${n} = "g:${n}:1.0"`).join("\n"));
  assert.equal(Object.keys(cat.extra.libraries).length, M.MAX_DEPS);
});

test("a line too long to be a person's is skipped, and the lines around it are still read", () => {
  const long = "x".repeat(2500);
  assert.deepEqual(names(M.readRequirements(`a==1\n${long}==1\nb==2\n`)), ["a", "b"]);
  assert.deepEqual(names(M.readGemfile(`gem "a"\ngem "${long}"\ngem "b"\n`)), ["a", "b"]);
  assert.deepEqual(names(M.readGoMod(`require a/a v1.0.0\nrequire ${long} v1.0.0\nrequire b/b v1.0.0\n`)), ["a/a", "b/b"]);
  /* the whole line is skipped, even when what makes it long is only padding after a real entry */
  const pad = " ".repeat(2500);
  assert.deepEqual(names(M.readRequirements(`a==1\npadded==1${pad}\nb==2\n`)), ["a", "b"]);
  assert.deepEqual(names(M.readGemfile(`gem "a"\ngem "padded"${pad}\ngem "b"\n`)), ["a", "b"]);
  assert.deepEqual(names(M.readCMake(`find_package(A)\nfind_package(Padded)${pad}\nfind_package(B)\n`)), ["A", "B"]);
});

/* ── which file gets which reader ────────────────────────────────────────────────────────── */

test("readerFor: the manifests that are read, at any depth", () => {
  const want = {
    "package.json": "package.json", "apps/web/package.json": "package.json", "pyproject.toml": "pyproject.toml", "requirements.txt": "requirements",
    "requirements-dev.txt": "requirements", "requirements/base.txt": "requirements", "composer.json": "composer.json", "Gemfile": "Gemfile",
    "pubspec.yaml": "pubspec.yaml", "App/App.csproj": "dotnet", "x.fsproj": "dotnet", "Directory.Packages.props": "dotnet", "pom.xml": "pom.xml",
    "build.gradle": "gradle", "app/build.gradle.kts": "gradle", "settings.gradle": "gradle", "settings.gradle.kts": "gradle",
    "gradle/libs.versions.toml": "catalog", "android/gradle/libs.versions.toml": "catalog", "Package.swift": "Package.swift", "go.mod": "go.mod",
    "Cargo.toml": "Cargo.toml", "vcpkg.json": "vcpkg.json", "conanfile.txt": "conanfile.txt", "CMakeLists.txt": "CMakeLists.txt",
  };
  for (const [rel, kind] of Object.entries(want)) assert.equal(M.readerFor(rel)?.kind, kind, rel);
});

test("readerFor: the files where sources and credentials live have no reader", () => {
  for (const rel of [
    "nuget.config", "NuGet.Config", "gradle.properties", "local.properties", "settings.xml", ".m2/settings.xml", ".npmrc", ".yarnrc.yml", ".pypirc", "pip.conf",
    "auth.json", ".env", "Gemfile.lock", "package-lock.json", "yarn.lock", "Cargo.lock", "go.sum", "pubspec.lock", "Podfile", "libs.versions.toml", "config/libs.versions.toml",
    "conanfile.py", "setup.py", "build.gradle.bak", "package.json.orig", "constructor", "__proto__", "toString", "", "requirements.txt/evil",
  ]) assert.equal(M.readerFor(rel), null, rel);
  for (const bad of [null, undefined, 7, {}]) assert.equal(M.readerFor(bad), null);
  assert.equal(M.readManifest(".npmrc", "//registry/:_authToken=x"), null);
});

test("readManifest: the kind, the deps, and never an exception", () => {
  assert.deepEqual(M.readManifest("apps/api/requirements.txt", "django==5.1\n"), { kind: "requirements", deps: [{ ecosystem: "pypi", name: "django", version: "5.1", dev: false }] });
  assert.deepEqual(M.readManifest("package.json", "not json"), { kind: "package.json", deps: [] });
  assert.deepEqual(M.readManifest("package.json", null), { kind: "package.json", deps: [] });
});

/* ── the readers and the registry agree ──────────────────────────────────────────────────── */

const WRITE = {
  npm: (n) => ["package.json", JSON.stringify({ dependencies: { [n]: "^1.0.0" } })],
  pypi: (n) => ["pyproject.toml", `[project]\ndependencies = ["${n}>=1.0"]\n`],
  cargo: (n) => ["Cargo.toml", `[dependencies]\n${n} = "1"\n`],
  go: (n) => ["go.mod", `module x\nrequire ${n} v1.0.0\n`],
  maven: (n) => ["pom.xml", `<project><dependencies><dependency><groupId>${n.split(":")[0]}</groupId><artifactId>${n.split(":")[1]}</artifactId></dependency></dependencies></project>`],
  gradlePlugin: (n) => ["build.gradle.kts", `plugins {\n    id("${n}")\n}\n`],
  nuget: (n) => ["App.csproj", `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="${n}" Version="1.0.0" /></ItemGroup></Project>`],
  composer: (n) => ["composer.json", JSON.stringify({ require: { [n]: "^1.0" } })],
  gem: (n) => ["Gemfile", `gem "${n}", "~> 1.0"\n`],
  pub: (n) => ["pubspec.yaml", `dependencies:\n  ${n}: ^1.0.0\n`],
  spm: (n) => ["Package.swift", `.package(url: "https://github.com/x/${n}.git", from: "1.0.0")`],
  vcpkg: (n) => ["vcpkg.json", JSON.stringify({ dependencies: [n] })],
  conan: (n) => ["conanfile.txt", `[requires]\n${n}/1.0.0\n`],
  cmake: (n) => ["CMakeLists.txt", `find_package(${n} REQUIRED)\n`],
};

test("every dependency a registry row detects by can be read back from a manifest that declares it", () => {
  assert.deepEqual(Object.keys(WRITE).sort(), [...DEP_ECOSYSTEMS].sort());
  const registry = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "stacks", "registry.json"), "utf8"));
  let checked = 0;
  for (const row of registry.stacks) {
    const tables = [row.detect?.deps, row.detect?.requires?.deps].filter(Boolean);
    for (const table of tables) for (const [eco, patterns] of Object.entries(table)) for (const pattern of patterns) {
      const sample = pattern === "*" ? "sample" : pattern.endsWith(":*") ? pattern.slice(0, -1) + "sample-artifact" : pattern;
      const [file, text] = WRITE[eco](sample);
      const r = M.readManifest(file, text);
      assert.ok(r, `${row.id}: no reader for ${file}`);
      assert.ok(r.deps.some((d) => d.ecosystem === eco && matchDep(eco, pattern, d.name)), `${row.id}: ${eco} ${pattern} is not read back from ${file}: ${JSON.stringify(r.deps)}`);
      checked++;
    }
  }
  assert.ok(checked > 80, `only ${checked} patterns checked`);
});

/* ── the module is pure, and fast on hostile input ───────────────────────────────────────── */

test("the readers open no file, start no process and reach no network: the module imports nothing that could", () => {
  const src = readFileSync(path.join(PACKAGE_ROOT, "lib", "index", "manifests.mjs"), "utf8");
  const imports = [...src.matchAll(/^import\s[^;]+?from\s+"([^"]+)";/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ["../stacksRegistry.mjs", "./toml.mjs"]);
  for (const banned of ["node:", "child_process", "fetch(", "import(", "eval(", "Function(", "require("]) assert.equal(src.includes(banned), false, banned);
});

const N = M.MAX_MANIFEST_BYTES;
const fill = (unit) => unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
const HOSTILE = {
  spaces: () => fill(" "),
  spacesLines: () => fill(" ".repeat(1900) + "\n"),
  oneLine: () => fill("a"),
  shortLines: () => fill("a\n"),
  opens: () => fill("{\n"),
  opensInline: () => fill("{".repeat(1900) + "\n"),
  parens: () => fill("(".repeat(1900) + "\n"),
  quotes: () => fill('"a'.repeat(900) + "\n"),
  quoteRuns: () => fill(('"' + "a".repeat(99)).repeat(19) + "\n"),
  comments: () => fill("/**/".repeat(450) + "\n"),
  commentOpen: () => fill("/* \n"),
  gemGroup: () => fill('gem "a", group:' + " ".repeat(1800) + "x\n"),
  gemDo: () => fill("group :development do\n"),
  idNear: () => fill("id ".repeat(600) + "\n"),
  idParen: () => fill("id(" + " ".repeat(1800) + "x\n"),
  wordsBrace: () => fill("a".repeat(1900) + "{\n"),
  parenBrace: () => fill("x(" + "a".repeat(1800) + ") {\n"),
  tagOpen: () => fill("<PackageReference "),
  tagOpenThenClose: () => fill("<PackageReference ").slice(0, N - 1) + ">",
  tagNoVersion: () => fill('<PackageReference Include="A.B">\n'),
  depOpen: () => fill("<dependency>"),
  depOpenThenClose: () => fill("<dependency>").slice(0, N - 13) + "</dependency>",
  xmlComments: () => fill("<!-- -->"),
  xmlCommentOpen: () => fill("<!--"),
  repositories: () => fill("<repositories>"),
  swiftPackage: () => fill(".package("),
  swiftUrl: () => fill('.package(url: "' + "a".repeat(380) + '", '),
  pepBrackets: () => fill("a" + "[".repeat(300) + "\n"),
  pepSpaces: () => fill("name" + " ".repeat(1900) + "\n"),
  pepOperators: () => fill("name" + ">=1,".repeat(450) + "\n"),
  yamlDeps: () => "dependencies:\n" + fill("  a:\n    b: c\n").slice(0, N - 14),
  yamlInline: () => "dependencies:\n" + fill("  a: {" + " ".repeat(1800) + "}\n").slice(0, N - 14),
  tomlTables: () => fill("[a]\n"),
  tomlArray: () => "[project]\ndependencies = [" + fill('"a",').slice(0, N - 40) + "]\n",
  tomlNested: () => fill("[[a.b.c]]\nx = { y = { z = 1 } }\n"),
  tomlDeep: () => "x = " + "[".repeat(100000) + "\n",
  jsonManyDeps: () => JSON.stringify({ dependencies: Object.fromEntries(Array.from({ length: 20000 }, (_, i) => ["p" + i, "^1." + i])) }),
  jsonLongSpec: () => JSON.stringify({ dependencies: { a: "x/".repeat(200000) } }),
  goRequire: () => "require (\n" + fill("a/b v1\n").slice(0, N - 10),
  conanRequires: () => "[requires]\n" + fill("a/1\n").slice(0, N - 11),
  cmakeSpaces: () => fill("find_package(" + " ".repeat(1800) + "\n"),
  cmakeMany: () => fill("find_package(A)\n"),
};

/**
 * >>> WHY a time limit is a test: a pattern that backtracks is a way to hang `phd index` with one
 * crafted file in a repository someone cloned. 200 ms is the design's limit (stacks.md §5.3). What
 * counts is the processor time of the reader, not the clock, which also runs while other programs
 * have the processor. A reader over it is run twice more and judged on its best time; the slowest
 * one takes about 70 ms, and a quadratic pattern is tens of seconds and fails all three.
 */
test("every reader finishes a hostile half-megabyte input inside 200 ms of processor time", { timeout: 120_000 }, () => {
  const LIMIT = 200;
  const used = (since) => { const { user, system } = process.cpuUsage(since); return (user + system) / 1000; };
  for (const [hostile, make] of Object.entries(HOSTILE)) {
    const text = make();
    assert.ok(text.length <= N, `${hostile} is over the cap and would not be read`);
    for (const [name, read] of READERS) {
      let best = Infinity;
      for (let run = 0; run < 3 && best > LIMIT; run++) {
        const from = process.cpuUsage();
        const r = read(text);
        best = Math.min(best, used(from));
        assert.ok(Array.isArray(r.deps));
      }
      assert.ok(best <= LIMIT, `${name} took ${best.toFixed(0)} ms on "${hostile}"`);
    }
  }
});
