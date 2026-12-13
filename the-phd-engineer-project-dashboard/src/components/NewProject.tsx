"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Plus, Package } from "lucide-react";
import { FolderPicker } from "./FolderPicker";
import { Dropdown } from "./Dropdown";
import { FrappeBootstrap, type BootstrapChoices } from "./FrappeBootstrap";

// What the project is built on — asked at creation so the app knows the shape from day one.
const FRAMEWORKS = [
  { value: "", label: "Choose a framework…" },
  { value: "frappe", label: "Frappe" },
  { value: "nextjs", label: "Next.js" },
  { value: "react", label: "React" },
  { value: "react-native", label: "React Native" },
  { value: "nodejs", label: "Node.js" },
  { value: "python", label: "Python" },
  { value: "django", label: "Django" },
  { value: "rust", label: "Rust" },
  { value: "zig", label: "Zig" },
  { value: "javascript", label: "JavaScript" },
  { value: "vanilla", label: "Vanilla (HTML / CSS / JS)" },
  { value: "other", label: "Other" },
];

type FrappeApp = { name: string; version: string | null; branch: string | null; core?: boolean };

export function NewProject() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [rootPath, setRootPath] = useState("");
  const [framework, setFramework] = useState("");
  /*
    >>> RULE (user directive): Frappe asks for ONE folder — the BENCH. Frappe is the exception
    among frameworks: a bench holds many apps, so WHICH app you are working on is chosen INSIDE
    the project (its Frappe tab), not at creation. Asking for a second path here was rejected as
    unnecessary. `rootPath` therefore holds the bench, and lib/projectPaths resolves the rest:
    `benchRoot()` returns it, and `codeRoot()` descends to `apps/<frappeApp>` once an app is picked.
    >>> RULE: Frappe is the FRAMEWORK; ERPNext is a product built on it — never one choice.
  */
  const [apps, setApps] = useState<FrappeApp[] | null>(null); // null = not scanned yet, [] = scanned, none found
  const [scanning, setScanning] = useState(false);
  const [scanMsg, setScanMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Empty folder + Frappe → offer to bootstrap a fresh bench instead of picking an app.
  const [isEmpty, setIsEmpty] = useState(false);
  const [bootstrap, setBootstrap] = useState<BootstrapChoices>({ frappeBranch: "version-15", erpnext: true, siteName: "dev.localhost", apps: [] });

  // Scan the BENCH (read-only) so its apps can be offered as the project. Debounced.
  useEffect(() => {
    if (framework !== "frappe" || !rootPath.trim()) { setApps(null); setScanMsg(""); setIsEmpty(false); return; }
    let cancelled = false;
    setScanning(true); setScanMsg("");
    const t = setTimeout(() => {
      fetch("/api/system/folder", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "frappe-apps", path: rootPath.trim() }),
      })
        .then((r) => r.json())
        .then((s) => {
          if (cancelled) return;
          setIsEmpty(!!s?.empty);
          const list: FrappeApp[] = (s && s.isBench && Array.isArray(s.apps)) ? s.apps : [];
          setApps(list);
          setScanMsg(list.length ? "" : s?.empty
            ? "This folder is empty — set up a fresh bench here (below)."
            : "No apps found under apps/ here. Point this at your bench (the folder holding apps/ and sites/).");
        })
        .catch(() => { if (!cancelled) { setApps([]); setScanMsg("Couldn't scan that folder."); } })
        .finally(() => { if (!cancelled) setScanning(false); });
    }, 400);
    return () => { cancelled = true; clearTimeout(t); };
  }, [framework, rootPath]);

  async function create() {
    if (!name.trim()) return;
    // A folder is mandatory — the project needs somewhere to live (indexing + its key file).
    if (!rootPath.trim()) { setError("Choose where your code lives — a folder is required."); return; }
    setBusy(true); setError("");
    const res = await fetch("/api/projects", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: name.trim(), rootPath: rootPath.trim(),
        framework: framework || undefined,
        // Frappe: rootPath IS the bench; which app is "the project" is chosen inside the project.
      }),
    });
    setBusy(false);
    if (res.ok) { setName(""); setRootPath(""); setFramework(""); setApps(null); router.refresh(); }
    else setError((await res.json().catch(() => ({}))).error || "could not create project");
  }

  const appOptions = [
    ...(apps || []).map((a) => ({
      value: a.name,
      label: `${a.name}${a.version ? ` · v${a.version}` : ""}${a.branch ? ` · ${a.branch}` : ""}`,
    })),
  ];

  return (
    <div className="card" style={{ padding: "1rem", display: "grid", gap: ".75rem", maxWidth: 560 }}>
      <label style={{ display: "grid", gap: ".22rem" }}>
        <span style={{ fontSize: ".82rem", fontWeight: 550 }}>Project name</span>
        <span className="muted" style={{ fontSize: ".73rem" }}>What you&apos;ll call it here. Must be different from your other projects.</span>
        <input className="input" placeholder="e.g. Checkout Service" value={name} onChange={(e) => { setName(e.target.value); setError(""); }} />
      </label>
      <label style={{ display: "grid", gap: ".22rem" }}>
        <span style={{ fontSize: ".82rem", fontWeight: 550 }}>{framework === "frappe" ? "Your bench folder on this computer" : "Where your code lives on this computer"}</span>
        <span className="muted" style={{ fontSize: ".73rem" }}>
          {framework === "frappe"
            ? "Your bench — the folder holding apps/ and sites/, where bench commands run. Which app you're working on is chosen inside the project, once it's created."
            : "The folder the app reads to map your project — required. Drop it here, Browse, or type the path."}
        </span>
        <FolderPicker
          value={rootPath}
          onChange={(v) => { setRootPath(v); setError(""); }}
          placeholder={framework === "frappe" ? "e.g. /Users/you/frappe-bench" : "e.g. /Users/you/code/my-app"}
        />
      </label>
      <label style={{ display: "grid", gap: ".22rem" }}>
        <span style={{ fontSize: ".82rem", fontWeight: 550 }}>What&apos;s it built on?</span>
        <span className="muted" style={{ fontSize: ".73rem" }}>The framework — so the app knows the project&apos;s shape (e.g. shows the Frappe view). You can change it later.</span>
        <Dropdown value={framework} onChange={setFramework} options={FRAMEWORKS} />
      </label>

      {/* No second folder: a bench is one path. We only REPORT what's inside it — picking the
          app you're working on happens inside the project (its Frappe tab), per the user rule. */}
      {framework === "frappe" && rootPath.trim() && !isEmpty && (
        <div className="card" style={{ padding: ".6rem .8rem", display: "grid", gap: ".25rem" }}>
          <span style={{ fontSize: ".8rem", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: ".35rem" }}>
            <Package size={14} /> {scanning ? "Looking inside this bench…" : appOptions.length ? `${appOptions.length} app${appOptions.length === 1 ? "" : "s"} found in this bench` : "Bench"}
          </span>
          <span className="muted" style={{ fontSize: ".73rem" }}>
            {appOptions.length
              ? <>You&apos;ll choose which app you&apos;re working on inside the project — and you can keep a prompt for each app.</>
              : scanMsg || "Point this at the folder that holds apps/ and sites/."}
          </span>
        </div>
      )}

      {/* An empty bench folder means there's nothing to point a project at yet — offer to set one up. */}
      {framework === "frappe" && rootPath.trim() && isEmpty && (
        <FrappeBootstrap benchDir={rootPath.trim()} value={bootstrap} onChange={setBootstrap} />
      )}

      {error && <div style={{ color: "var(--danger)", fontSize: ".8rem" }}>{error}</div>}
      <button className="btn btn-accent" onClick={create} disabled={busy} style={{ justifySelf: "start" }}><Plus size={15} /> {busy ? "Adding…" : "Add project"}</button>
    </div>
  );
}
