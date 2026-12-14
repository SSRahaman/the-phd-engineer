import type { Metadata } from "next";
import { DriveManager } from "@/components/DriveManager";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Drive" };

export default function DrivePage() {
  return <div className="page"><DriveManager /></div>;
}
