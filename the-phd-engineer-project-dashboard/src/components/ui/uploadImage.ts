/*
  The ONE way an editor uploads an image.

  >>> RULE: every upload says which project it belongs to and HOW the file arrived
  (`/api/uploads?name=…&project=…&source=paste|drop|pick`). The Files list shows that value.
  WHERE the image is used (a card, a note, a doc) is not sent: the server works that out itself
  from what refers to the file. An editor with no project (Settings, the Drive) sends none.
*/

/** How the file reached the editor: pasted, dropped on it, or chosen with the file picker. */
export type UploadVia = "paste" | "drop" | "pick";
export interface UploadTarget { projectId?: string | null; via?: UploadVia }

export function uploadUrl(name: string, target: UploadTarget = {}): string {
  const q = new URLSearchParams({ name: name || "image.png" });
  if (target.projectId) q.set("project", target.projectId);
  if (target.via) q.set("source", target.via);
  return `/api/uploads?${q.toString()}`;
}

/** The stored image's URL, or what went wrong in words a person can act on. */
export async function uploadImage(file: File, target: UploadTarget = {}): Promise<{ url: string } | { error: string }> {
  try {
    const res = await fetch(uploadUrl(file.name, target), {
      method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file,
    });
    const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
    if (res.ok && data?.url) return { url: data.url };
    // >>> WHY the trim: the server's reason may already be a full sentence (the SVG limit is one); it ends with one period, not two.
    return { error: data?.error ? `The image was not uploaded: ${data.error.replace(/\.\s*$/, "")}.` : "The image was not uploaded. Check the connection and try again." };
  } catch {
    return { error: "The image was not uploaded. Check the connection and try again." };
  }
}
