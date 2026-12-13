import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getStore } from "@/lib/store";
import { FlowCanvas } from "@/components/FlowCanvas";

export const dynamic = "force-dynamic";

export default async function FlowView({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const flow = await (await getStore()).getFlow(id);
  if (!flow) notFound();

  let scene: { els: Record<string, unknown>[] };
  try { scene = JSON.parse(flow.scene); } catch { scene = { els: [] }; }

  return (
    <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column" }}>
      <header style={{ display: "flex", alignItems: "center", gap: ".75rem", padding: ".6rem 1rem", borderBottom: "1px solid var(--line)", background: "var(--surface)" }}>
        <Link href="/flow" className="btn btn-ghost"><ArrowLeft size={16} /></Link>
        <div style={{ fontWeight: 650 }}>{flow.title}</div>
        <span className="chip">{flow.kind}</span>
        <span className="muted" style={{ fontSize: ".74rem", marginLeft: "auto" }}>drag nodes &amp; edit labels — changes save to this map</span>
      </header>
      <div style={{ flex: 1, minHeight: 0 }}>
        <FlowCanvas scene={scene} editable flowId={flow.id} projectId={flow.projectId ?? undefined} title={flow.title} />
      </div>
    </div>
  );
}
