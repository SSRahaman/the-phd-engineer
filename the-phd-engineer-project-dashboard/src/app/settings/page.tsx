import type { Metadata } from "next";
import { SettingsView } from "@/components/SettingsView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return <div className="page"><SettingsView /></div>;
}
