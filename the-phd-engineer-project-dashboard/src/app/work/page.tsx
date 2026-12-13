import { AllWork } from "@/components/AllWork";

export const dynamic = "force-dynamic";

export default function WorkPage() {
  return (
    <div>
      <header style={{ marginBottom: "1rem" }}>
        <h1 style={{ fontSize: "1.4rem", fontWeight: 700 }}>All work</h1>
        <p className="muted" style={{ fontSize: ".85rem", marginTop: ".25rem" }}>
          Every project's open <strong>tasks</strong>, <strong>bugs</strong> and <strong>improvements</strong> in one
          place — filter by project. Each links back to its project.
        </p>
      </header>
      <AllWork />
    </div>
  );
}
