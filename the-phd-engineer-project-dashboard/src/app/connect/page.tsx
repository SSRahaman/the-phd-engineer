import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { listDevices } from "@/lib/devices";
import { plural } from "@/lib/fmt";
import { publicOrigin } from "@/lib/runtime";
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
          </li>
        </ol>
        <p className="muted">
          {devices.length === 0 ? "No device has connected yet." : <>{plural(devices.length, "device")} connected. <Link className="link" href="/devices">Devices</Link></>}
        </p>
      </div>
    </div>
  );
}
