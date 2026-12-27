import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { agentUpdateAvailable, desktopInstall, keepOnPath, repositoryInstall } from "@/lib/agentInstall";
import { currentUser } from "@/lib/auth/current";
import { canManageDevice } from "@/components/devices/canManage";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PartFailed } from "@/components/ui/PartFailed";
import { downloadCommands, packagedVersion } from "@/lib/agentDownload";
import { listDevices } from "@/lib/devices";
import { plural } from "@/lib/fmt";
import { authRequired, publicOrigin } from "@/lib/runtime";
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
  const [base, devices, available, user] = await Promise.all([
    origin(), listDevices().catch(() => null), packagedVersion(), currentUser(),   // the commands are still worth showing
  ]);
  const viewer = { authRequired: authRequired(), user };
  const older = (devices ?? []).filter(d => canManageDevice(viewer, d.userId) && agentUpdateAvailable(d.agentVersion, available));
  const download = downloadCommands(base);
  const via = { origin: base, headers: {} };
  const tools = summarizeTools(buildTools(via));
  const attach = [
    { address: guideUri(), what: "The guide to this dashboard." },
    ...buildResources(via).templates.map((r) => ({ address: r.uriTemplate, what: r.description ?? r.title ?? r.name })),
  ];
  const prompts = buildPrompts(via);
  return (
    <div className="page">
      <LiveRefresh areas={["devices"]} />
      <PageHeader title="Connect" />
      <div className="stack">
        <div className="split split-wide">
        <ol className="steps">
          <li id="agent" className="panel">
            <h2 className="section-title">Connect Claude Code with the agent</h2>
            {download && older.length > 0 && (
              <div className="notice" role="status">
                <strong>Agent {available} available.</strong> {older.map(d => d.name).join(", ")} last reported an older version.
                {" "}Run the download command below on each computer you want to update. It also updates the PhD Engineer skill there. Sign-in and linked projects stay as they are, and background sync where somebody switched it on.
                {" "}<Link className="link" href="/devices">Review devices</Link>
              </div>
            )}
            <p className="muted">Use Terminal on each computer. You need Node.js 18 or newer, npm, Git and Claude Code.</p>
            {download && <div className="stack-sm">
              <span className="label">Download and install on macOS or Linux{available && ` · Agent ${available}`}</span>
              <p className="hint">Copy this command and run it in any folder. It uses curl and npm to install the agent in <code>~/.local</code> and prints its version. On a computer that is already set up, it also updates the skill in <code>~/.claude</code>. No repository download or sudo needed.</p>
              <Command text={download.agent} />
              <p className="hint">Keep this command private. It expires 15 minutes after you open this page. Reload to get a fresh one.</p>
            </div>}
            <details open={!download}>
              <summary className="link">Install from an existing local copy</summary>
              <div className="stack-sm">
                <p className="hint">If the repository is at <code>~/Desktop/the-phd-engineer</code>, run this from any folder.</p>
                <Command text={desktopInstall} />
                <p className="hint">Repository somewhere else? Open Terminal in the folder containing both <code>the-phd-engineer</code> and <code>the-phd-engineer-project-dashboard</code>, then run this instead.</p>
                <Command text={repositoryInstall} />
                <p className="hint">Keep the local copy in place for this installation method.</p>
              </div>
            </details>
            <div className="stack-sm">
              <span className="label">Keep phd available in every new Terminal window</span>
              <p className="hint">Once on each Mac. On Linux, write <code>~/.bashrc</code> in place of <code>~/.zshrc</code>.</p>
              <Command text={keepOnPath} />
            </div>
            <div className="stack-sm">
              <span className="label">Sign in to this dashboard</span>
              <Command text={`phd login --url ${base}`} />
              <p className="hint">A page opens in your browser. If it does not, open the link that Terminal shows. Check that the codes match, click <strong>Approve</strong> and wait for Terminal to confirm the sign-in.</p>
            </div>
            <div className="stack-sm">
              <span className="label">Set up Claude Code</span>
              <p className="hint">Once on each computer. This installs the PhD Engineer skill in <code>~/.claude</code>, registers the MCP server and enables automatic session and Git sync for linked projects.</p>
              <Command text="phd setup" />
            </div>
            <div className="stack-sm">
              <span className="label">Link a project and check the connection</span>
              <p className="hint">Open Terminal in the Git checkout you want to sync. Git is required. Choose a project or type <code>n</code> to create one, then run the check.</p>
              <Command text="phd link" />
              <Command text="phd doctor" />
              <p className="hint">Use the same project reference on each computer. The agent reads the GitHub or GitLab remote and downloads project context. See Knowledge → Docs for status. Run <code>phd context sync</code> to sync now.</p>
            </div>
            {download && <details>
              <summary className="link">Optional · Only the skill, without the agent</summary>
              <div className="stack-sm">
                <p className="hint">Skip this if you ran <code>phd setup</code>, which already installs the skill. Use it on a computer where Claude Code should know the PhD Engineer method and send nothing to this dashboard. It downloads the skill into <code>~/.claude/skills/the-phd-engineer</code>.</p>
                <Command text={download.skill} />
                <p className="hint">Keep this command private. It expires after 15 minutes, like the first one.</p>
              </div>
            </details>}
            <details>
              <summary className="link">Optional · Continue a session from another computer</summary>
              <p className="hint">Use this only after a session has synced to this project from the other computer.</p>
              <Command text="phd pull" />
            </details>
          </li>
          <li className="panel">
            <h2 className="section-title">Alternative · Connect an MCP client directly</h2>
            <p className="muted">Skip this if you ran <code>phd setup</code>. A direct connection gives you dashboard tools without session or Git sync.</p>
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
        </div>
        {!devices ? <PartFailed what="The devices" /> : <p className="muted">
          {devices.length === 0 ? "No device has connected yet." : <>{plural(devices.length, "device")} connected. <Link className="link" href="/devices">Devices</Link></>}
        </p>}
      </div>
    </div>
  );
}
