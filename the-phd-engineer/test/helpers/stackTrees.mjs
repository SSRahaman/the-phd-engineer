/**
 * Project trees for the stack-detection tests, built in the OS temp dir from a plain spec.
 *
 * >>> WHY built and not checked in: `node --test test/` runs every `.js` / `.mjs` under `test/` as a
 * test file on older Node versions, and a checked-in `fixture/next.config.js` would be executed.
 * A tree is `{ "relative/path": "file text" }`; a path that ends in "/" is an empty folder.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { tempDir, writeTree } from "./fixtures.mjs";

/** Write `files` into a fresh temp dir. → its absolute path. */
export function tree(files) {
  const root = tempDir("phd-stack-");
  const texts = {};
  for (const [rel, text] of Object.entries(files)) {
    if (rel.endsWith("/")) mkdirSync(path.join(root, rel), { recursive: true });
    else texts[rel] = text;
  }
  return writeTree(root, texts);
}

/* ---- manifest texts, the way each ecosystem's tool writes them ---- */

export const pkg = (deps = {}, dev = {}) => JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: deps, devDependencies: dev }, null, 2) + "\n";
export const composer = (require = {}) => JSON.stringify({ name: "acme/fixture", require }, null, 2) + "\n";
export const requirements = (...lines) => lines.join("\n") + "\n";
export const pyproject = (...deps) => `[project]\nname = "fixture"\nversion = "0.1.0"\ndependencies = [${deps.map((d) => JSON.stringify(d)).join(", ")}]\n`;
export const cargo = (deps = {}) => `[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2024"\n\n[dependencies]\n${Object.entries(deps).map(([n, v]) => `${n} = "${v}"`).join("\n")}\n`;
export const pubspec = ({ flutter = false, deps = {} } = {}) =>
  `name: fixture\nenvironment:\n  sdk: ^3.8.0\ndependencies:\n${flutter ? "  flutter:\n    sdk: flutter\n" : ""}${Object.entries(deps).map(([n, v]) => `  ${n}: ${v}`).join("\n")}\n`;
export const gradle = (...pluginIds) => `plugins {\n${pluginIds.map((id) => `    id("${id}")`).join("\n")}\n}\n`;
export const cmake = (...packages) => `cmake_minimum_required(VERSION 3.28)\nproject(fixture)\n${packages.map((p) => `find_package(${p} REQUIRED)`).join("\n")}\n`;

/** The trees the design's precedence examples name (stacks.md §3.2), by a short name. */
export const TREES = {
  laravelWithNode: {
    "artisan": "#!/usr/bin/env php\n", "composer.json": composer({ "php": "^8.3", "laravel/framework": "^12.0" }), "package.json": pkg({}, { vite: "^7.0.0" }),
  },
  djangoWithNode: {
    "manage.py": "#!/usr/bin/env python\n", "requirements.txt": requirements("Django==5.2.1", "psycopg[binary]>=3.2"), "package.json": pkg({}, { esbuild: "^0.25.0" }),
  },
  nextTailwind: {
    "next.config.ts": "export default {};\n", "tsconfig.json": "{}\n", "package.json": pkg({ next: "^16.5.1", react: "^19.2.0", "react-dom": "^19.2.0" }, { tailwindcss: "^4.1.0", typescript: "^5.9.0" }),
  },
  electronReact: {
    "package.json": pkg({ react: "^19.2.0" }, { electron: "^39.0.0", "electron-builder": "^26.0.0" }), "electron-builder.yml": "appId: com.example.fixture\n",
  },
  expo: {
    "app.json": "{}\n", "package.json": pkg({ expo: "~54.0.0", react: "19.1.0", "react-native": "0.81.4" }),
  },
  tauri: {
    "package.json": pkg({ react: "^19.2.0", "@tauri-apps/api": "^2.8.0" }), "index.html": "<!doctype html>\n",
    "src-tauri/Cargo.toml": cargo({ tauri: "2.8.5", serde: "1" }), "src-tauri/tauri.conf.json": "{}\n",
  },
  pythonAndNext: {
    "pyproject.toml": pyproject("httpx>=0.28"), "package.json": pkg({ next: "16.5.1", react: "19.2.0" }),
  },
  flutter: {
    "pubspec.yaml": pubspec({ flutter: true, deps: { http: "^1.5.0" } }), "lib/main.dart": "void main() {}\n",
    "linux/CMakeLists.txt": cmake(), "windows/CMakeLists.txt": cmake(),
    "android/build.gradle": gradle(), "android/app/build.gradle": gradle("com.android.application", "org.jetbrains.kotlin.android"),
    "android/app/src/main/AndroidManifest.xml": "<manifest/>\n",
    "ios/Runner.xcodeproj/project.pbxproj": "// !$*UTF8*$!\n", "web/index.html": "<!doctype html>\n",
  },
  bareReactNative: {
    "package.json": pkg({ react: "19.1.0", "react-native": "0.81.4" }), "metro.config.js": "module.exports = {};\n", "app.json": "{}\n",
    "ios/App.xcodeproj/project.pbxproj": "// !$*UTF8*$!\n", "android/app/build.gradle": gradle("com.android.application"),
    "android/app/src/main/AndroidManifest.xml": "<manifest/>\n",
  },
  androidOnly: {
    "android/app/src/main/AndroidManifest.xml": "<manifest/>\n", "README.md": "# fixture\n",
  },
  monorepo: {
    "README.md": "# fixture\n",
    "frontend/package.json": pkg({ next: "16.5.1", react: "19.2.0" }), "frontend/next.config.mjs": "export default {};\n",
    "backend/manage.py": "#!/usr/bin/env python\n", "backend/requirements.txt": requirements("django>=5.2"),
  },
  pureDart: { "pubspec.yaml": pubspec({ deps: { args: "^2.7.0" } }), "bin/tool.dart": "void main() {}\n" },
  xcode: { "App.xcodeproj/project.pbxproj": "// !$*UTF8*$!\n", "App/AppDelegate.swift": "import UIKit\n" },
  astro: { "astro.config.mjs": "export default {};\n", "package.json": pkg({ astro: "^5.14.0" }) },
};
