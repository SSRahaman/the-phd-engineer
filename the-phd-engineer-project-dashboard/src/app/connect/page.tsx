import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { listDevices } from "@/lib/devices";
import { plural } from "@/lib/fmt";
import { publicOrigin } from "@/lib/runtime";
import { AGENT_LOCAL_TOOLS, summarizeTools, type ToolEffect } from "@/lib/mcp/summary";
import { guideUri } from "@/lib/mcp/uris";
import { buildTools } from "@/app/api/mcp/tools";
import { buildResources } from "@/app/api/mcp/resources";
import { buildPrompts } from "@/app/api/mcp/prompts";
import { Badge, type Tone } from "@/components/ui/Badge";
import { CopyButton } from "@/components/ui/CopyButton";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Connect" };

/*
  How to connect Claude: the agent on each computer, or the MCP endpoint alone.

  >>> The commands carry THIS deployment's origin, the same one the CLI and OAuth are told
  (`publicOrigin`: the configured URL first, the request's host only as the fallback) — a command
  copied from here must point at the address the device will be told to trust.
*/
async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host");
  const forwarded = new Headers();
  if (host) forwarded.set("x-forwarded-host", host);
  const proto = h.get("x-forwarded-proto");
  if (proto) forwarded.set("x-forwarded-proto", proto);
  return publicOrigin(new Request("http://localhost/", { headers: forwarded }));
}

/*
  What Claude gets, read from the SAME tables the endpoint serves (`api/mcp/tools.ts`,
  `resources.ts`, `prompts.ts`) — never a second list typed here, which would be wrong the first
  time a tool is added.

  >>> RULE: nothing is called. The tables are only described: a tool's `run`, a resource's `read`
  and a prompt's `get` are never invoked from this page, so building them needs no identity.
*/
const EFFECT: Record<ToolEffect, { label: string; tone: Tone }> = {
  reads: { label: "Reads", tone: "neutral" },
  adds: { label: "Adds", tone: "neutral" },
  replaces: { label: "Replaces or removes", tone: "warn" },
};

function Command({ text }: { text: string }) {
  return (
    <div className="command">
      <code>{text}</code>
      <CopyButton text={text} name="Copy command" />
    </div>
  );
}

export default async function ConnectPage() {
  const [base, devices] = await Promise.all([origin(), listDevices().catch(() => [])]);
  const via = { origin: base, headers: {} };
  const tools = summarizeTools(buildTools(via));
  const attach = [
    { address: guideUri(), what: "The guide to this dashboard." },
    ...buildResources(via).templates.map((r) => ({ address: r.uriTemplate, what: r.description ?? r.title ?? r.name })),
  ];
  const prompts = buildPrompts(via);
  return (
    <div className="page page-narrow">
      <PageHeader title="Connect" />
      <div className="stack">
        <ol className="steps">
          <li className="panel">
            <h2 className="section-title">On each computer</h2>
            <p className="muted">The agent syncs Claude Code sessions, keeps the project&apos;s SOP in front of Claude and reports git state.</p>
            {/* >>> The agent is installed from a clone: it is not published to a package registry,
                so an `npx <name>` line here would fetch nothing — or somebody else's package. */}
            <div className="stack-sm">
              <span className="label">Install the agent — run in the root of a clone of the repository</span>
              <Command text="npm install -g ./the-phd-engineer" />
            </div>
            <div className="stack-sm">
              <span className="label">Sign in, then set up Claude Code</span>
              <Command text={`phd login --url ${base}`} />
              <Command text="phd setup" />
            </div>
            <div className="stack-sm">
              <span className="label">Inside each project folder</span>
              <Command text="phd link" />
            </div>
            <div className="stack-sm">
              <span className="label">Continue a session from another computer</span>
              <Command text="phd pull" />
            </div>
          </li>
          <li className="panel">
            <h2 className="section-title">Any MCP client</h2>
            <p className="muted">The dashboard&apos;s tools without the agent: no session sync and no git state.</p>
            <Command text={`claude mcp add --transport http phd ${base}/api/mcp`} />
            <div className="stack-sm">
              <span className="label">Server address, for an app that asks for one</span>
              <Command text={`${base}/api/mcp`} />
            </div>
          </li>
        </ol>
        <section className="panel stack" aria-labelledby="claude-gets">
          <h2 className="section-title" id="claude-gets">What Claude gets</h2>
          <div className="stack-sm">
            <span className="label">Tools Claude calls</span>
            <p className="muted">
              {plural(tools.total, "tool")}: {tools.reads} only read, {tools.adds} add, {tools.replaces} can replace or remove. {tools.outside} reach your git host.
              A token with read permission gets the {tools.reads} that read. The agent on a computer adds {AGENT_LOCAL_TOOLS} of its own.
            </p>
            <details>
              <summary className="link">All tools ({tools.total})</summary>
              <table className="table">
                <thead><tr><th>Tool</th><th>Name</th><th>Effect</th></tr></thead>
                <tbody>
                  {tools.rows.map((r) => (
                    <tr key={r.name}>
                      <td data-label="Tool">{r.title}</td>
                      <td data-label="Name" className="mono cell-quiet">{r.name}</td>
                      <td data-label="Effect"><Badge tone={EFFECT[r.effect].tone}>{EFFECT[r.effect].label}</Badge>{r.outside ? <> <Badge>Git host</Badge></> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </div>
          <div className="stack-sm">
            <span className="label">What you can attach to a conversation</span>
            <table className="table">
              <thead><tr><th>Address</th><th>Attaches</th></tr></thead>
              <tbody>
                {attach.map((r) => (
                  <tr key={r.address}>
                    <td data-label="Address" className="mono">{r.address}</td>
                    <td data-label="Attaches">{r.what}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="stack-sm">
            <span className="label">What you can start</span>
            <table className="table">
              <thead><tr><th>Prompt</th><th>Takes</th><th>Does</th></tr></thead>
              <tbody>
                {prompts.map((p) => (
                  <tr key={p.name}>
                    <td data-label="Prompt" className="mono">{p.name}</td>
                    <td data-label="Takes">{p.arguments.map((a) => (a.required ? a.name : `${a.name} (optional)`)).join(", ")}</td>
                    <td data-label="Does">{p.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Attaching and starting only read. Skills appear once the owner has published them.</p>
          </div>
        </section>
        <p className="muted">
          {devices.length === 0 ? "No device has connected yet." : <>{plural(devices.length, "device")} connected. <Link className="link" href="/devices">Devices</Link></>}
        </p>
      </div>
    </div>
  );
}
