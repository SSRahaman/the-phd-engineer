import { ClaudeWorkspace } from "@/components/ClaudeWorkspace";

export const dynamic = "force-dynamic";

export default function ClaudePage() {
  return (
    <div>
      <header style={{ marginBottom: "1rem" }}>
        <h1 style={{ fontSize: "1.4rem", fontWeight: 700 }}>.claude workspace</h1>
        <p className="muted" style={{ fontSize: ".85rem", marginTop: ".25rem" }}>
          Everything Claude keeps on this machine (<code>~/.claude</code>) — your <strong>sessions</strong>,
          <strong> memory</strong>, and installed <strong>skills</strong>. The folder itself is never
          written to; you can give a session your own <strong>name</strong> (kept here, not in the folder)
          and search by name, path or id.
        </p>
      </header>
      <ClaudeWorkspace scope="global" />
    </div>
  );
}
