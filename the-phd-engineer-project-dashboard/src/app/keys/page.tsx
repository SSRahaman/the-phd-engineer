import { KeysManager } from "@/components/KeysManager";

export const dynamic = "force-dynamic";

export default function KeysPage() {
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>API keys</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>
          Create a key and paste it into the CLI so Claude (via the <code>the-phd-engineer</code> skill + MCP) can read and build your mind-maps and boards. Keys are stored hashed — copy one when it's shown; it can't be revealed again.
        </p>
      </header>
      <KeysManager />
    </div>
  );
}
