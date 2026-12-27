import type { Metadata } from "next";
import Link from "next/link";
import { getFileSettings } from "@/lib/attachments";
import { plural } from "@/lib/fmt";
import { PageHeader } from "@/components/ui/PageHeader";
import { FilesList } from "@/components/files/FilesList";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Files" };

/*
  >>> The retention line is read here, on the server (the same value GET /api/files/settings
  serves), so it is in the first paint and the list below does not repeat it.
*/
export default async function FilesPage() {
  const settings = await getFileSettings().catch(() => null);
  const days = settings?.attachmentRetentionDays ?? 0;
  return (
    <div className="page">
      <PageHeader title="Files" meta={<>
        {settings && <span>{days > 0 ? `Unused pasted files are removed after ${plural(days, "day")}.` : "Unused pasted files are kept until you delete them."}</span>}
        <Link className="link" href="/settings?tab=files">Change retention</Link>
      </>} />
      <FilesList />
    </div>
  );
}
