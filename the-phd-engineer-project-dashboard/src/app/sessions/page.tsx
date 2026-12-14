import type { Metadata } from "next";
import { PageHeader } from "@/components/ui/PageHeader";
import { SessionList } from "@/components/sessions/SessionList";

export const metadata: Metadata = { title: "Sessions" };

export default function SessionsPage() {
  return (
    <div className="page">
      <PageHeader title="Sessions" />
      <SessionList />
    </div>
  );
}
