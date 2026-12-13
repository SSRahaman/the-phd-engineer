"use client";
import { useState } from "react";
import { GitBranch, KeyRound, HardDrive, Info, Library } from "lucide-react";
import { ForgeVault } from "./ForgeVault";
import { KeysManager } from "./KeysManager";
import { StorageSettings } from "./StorageSettings";
import { ResourcesTab } from "./ResourcesTab";

/*
  Settings — topic-wise tabs, so a layman finds one thing at a time instead of a
  wall of options. Each tab is a self-contained section with a plain-language
  intro. New settings slot in as another tab (e.g. the storage wizard, Pass 12).
*/

const TABS = [
  { id: "accounts", label: "Git accounts", icon: GitBranch },
  { id: "keys", label: "API keys", icon: KeyRound },
  { id: "resources", label: "Resources", icon: Library },
  { id: "storage", label: "Storage & data", icon: HardDrive },
  { id: "about", label: "About", icon: Info },
] as const;

export function SettingsView() {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("accounts");
  return (
    <div>
      <header style={{ marginBottom: "1rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Settings</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>Everything you can configure, grouped by topic. Pick a tab.</p>
      </header>

      <nav style={{ display: "flex", gap: ".2rem", flexWrap: "wrap", borderBottom: "1px solid var(--line)", marginBottom: "1.25rem" }}>
        {TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)} className="btn btn-ghost"
            style={{ borderRadius: 0, borderBottom: `2px solid ${tab === id ? "var(--accent)" : "transparent"}`, color: tab === id ? "var(--accent)" : "var(--muted)", fontWeight: tab === id ? 600 : 500 }}>
            <Icon size={15} /> {label}
          </button>
        ))}
      </nav>

      <Section show={tab === "accounts"} title="Git accounts" intro="Connect GitHub / GitLab once, then pick a default per project (its Git tab). Pushes and pull requests use it.">
        <ForgeVault />
      </Section>
      <Section show={tab === "keys"} title="API keys" intro="The key you paste into the CLI so Claude (via the the-phd-engineer skill) can read and build your projects. Copy it when shown — it can't be revealed again.">
        <KeysManager />
      </Section>
      <Section show={tab === "resources"} title="Resources — cloud product knowledge" intro="Every cloud product, with your own notes on what it is, when to use it and when not to. Claude reads these before proposing a deployment, and they're the plain-language introduction for anyone new to cloud.">
        <ResourcesTab />
      </Section>

      <Section show={tab === "storage"} title="Storage & data" intro="Where your workspace lives, how to move it (an external SSD works), and your backups.">
        <StorageSettings />
      </Section>
      <Section show={tab === "about"} title="About" intro="">
        <AboutTab />
      </Section>
    </div>
  );
}

function Section({ show, title, intro, children }: { show: boolean; title: string; intro: string; children: React.ReactNode }) {
  if (!show) return null;
  return (
    <section className="phd-fade-in">
      <h2 style={{ fontSize: "1.1rem", fontWeight: 650, marginBottom: ".2rem" }}>{title}</h2>
      {intro && <p className="muted" style={{ fontSize: ".82rem", marginBottom: ".9rem" }}>{intro}</p>}
      {children}
    </section>
  );
}

function AboutTab() {
  return (
    <div className="card" style={{ padding: "1.2rem", maxWidth: 620, display: "grid", gap: ".5rem" }}>
      <div style={{ fontSize: "1.05rem", fontWeight: 700 }}>The PhD Engineer</div>
      <p className="muted" style={{ fontSize: ".85rem" }}>Your project&apos;s big-brain dashboard — mind-map, boards, docs, Drive, and Git — that Claude reads and builds through the <code>the-phd-engineer</code> skill.</p>
      <p className="muted" style={{ fontSize: ".8rem" }}>Connect it to Claude from the <strong>API keys</strong> tab, then install the skill: <code>npm install -g the-phd-engineer</code>.</p>
    </div>
  );
}
