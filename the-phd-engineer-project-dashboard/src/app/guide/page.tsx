import type { Metadata } from "next";
import { GuideView } from "@/components/GuideView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Guide" };

export default function GuidePage() {
  return <div className="page"><GuideView /></div>;
}
