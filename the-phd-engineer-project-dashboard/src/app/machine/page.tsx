import type { Metadata } from "next";
import { MachineView } from "@/components/host/MachineView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Machine" };

/*
  The machine this dashboard runs on: its processor, memory, disks, listening ports, busiest
  programs and the Claude Code programs running on it.

  >>> WHY the page reads nothing itself: the figures change every few seconds, so the view asks
  `GET /api/host` from the browser and keeps asking while it is open. The page is only the frame.
  >>> RESTRICTION: who may look is decided by that route (a signed-in admin, and only where sign-in
  is required), never here. Someone who opens this address without the right sees the reason in
  words and no figure. See `src/lib/host/README.md`.
*/
export default function MachinePage() {
  return (
    <div className="page">
      <MachineView />
    </div>
  );
}
