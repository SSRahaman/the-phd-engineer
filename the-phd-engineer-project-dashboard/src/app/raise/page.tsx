import Link from "next/link";
import { RaiseItem } from "@/components/RaiseItem";

export const dynamic = "force-dynamic";

export default function RaisePage() {
  return (
    <div style={{ maxWidth: 720 }}>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Raise a task or issue</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>
          Pick a project, write it in rich text (type <code>$</code> for shortcuts — set them up in{" "}
          <Link href="/abbreviations" style={{ color: "var(--accent)" }}>Abbreviations</Link>). The board stays AI-managed; this is what you hand Claude.
        </p>
      </header>
      <div className="card" style={{ padding: "1.1rem" }}>
        <RaiseItem />
      </div>
    </div>
  );
}
