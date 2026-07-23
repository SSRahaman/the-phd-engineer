import { DriveManager } from "@/components/DriveManager";

export const dynamic = "force-dynamic";

export default function DrivePage() {
  return (
    <div>
      <header style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>Drive</h1>
        <p className="muted" style={{ fontSize: ".85rem" }}>Your workspace files — folders, uploads, and markdown docs. Backed by object storage.</p>
      </header>
      <DriveManager />
    </div>
  );
}
