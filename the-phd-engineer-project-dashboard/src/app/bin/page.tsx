import type { Metadata } from "next";
import { BIN_SHOWN } from "@/lib/bin";
import { getStore } from "@/lib/store";
import { BinView } from "@/components/BinView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Bin" };

export default async function BinPage() {
  // Rendered with its entries, so the list is there on first paint; BinView keeps it current.
  return <BinView initial={await (await getStore()).listTrash(BIN_SHOWN)} most={BIN_SHOWN} />;
}
