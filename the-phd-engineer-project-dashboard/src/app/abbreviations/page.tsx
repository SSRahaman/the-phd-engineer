import { AbbrManager } from "@/components/AbbrManager";

export const dynamic = "force-dynamic";

export default function AbbreviationsPage() {
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Abbreviations</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>
          Text-expansion shortcuts for the <code>$</code>-menu in every rich-text box — e.g. <code>$me</code> → your name, <code>$sig</code> → a signature.
        </p>
      </header>
      <AbbrManager />
    </div>
  );
}
