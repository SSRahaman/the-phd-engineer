import { ingestSkip, SKILL_LIMITS } from "./contract";
import type { PickedFile } from "./clientUpload";
import { crc32, listZip, ZipError } from "./zip";

/** The browser sends ZIP entries through the same paged upload as a folder.
 * Check the directory (including overlaps and paths) before opening any entry.
 * The compressed archive must fit in the browser. Inflate one entry at a time
 * and stop on a dishonest size, excessive expansion or a broken checksum.
 */
export async function unpackForUpload(zip: Blob): Promise<PickedFile[]> {
  const entries = listZip(new Uint8Array(await zip.arrayBuffer()), { maxEntries: 65534 });
  const size = entries.reduce((n, e) => n + e.size, 0);
  if (size > Math.max(SKILL_LIMITS.zipInflatedBytes, zip.size * 100)) {
    throw new ZipError("This archive expands unusually far. Check its contents before extracting it.");
  }
  const files: PickedFile[] = [];
  for (const e of entries) {
    if (ingestSkip(e.name)) {
      files.push({ path: e.name, file: new Blob() });
      continue;
    }
    const raw = zip.slice(e.dataStart, e.dataStart + e.compressedSize);
    const stream = e.method === 8 ? raw.stream().pipeThrough(new DecompressionStream("deflate-raw")) : raw.stream();
    let read = 0, sum = 0;
    const checked = stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, out) {
        read += chunk.byteLength;
        if (read > e.size) throw new ZipError("The archive contains an incorrect file size.");
        sum = crc32(chunk, sum);
        out.enqueue(chunk);
      },
    }));
    const file = await new Response(checked).blob();
    if (read !== e.size || sum !== e.crc32) throw new ZipError("The archive contains a damaged file.");
    files.push({ path: e.name, file });
  }
  return files;
}
