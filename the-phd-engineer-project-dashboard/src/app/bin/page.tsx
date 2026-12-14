import type { Metadata } from "next";
import { getStore } from "@/lib/store";
import { BinView } from "@/components/BinView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Bin" };

export default async function BinPage() {
  // Rendered with its entries, so the list is there on first paint; BinView keeps it current.
  return <BinView initial={await (await getStore()).listTrash()} />;
}
