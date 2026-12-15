import { Transform } from "node:stream";

/**
 * A pass-through stream that counts the bytes going by.
 *
 * >>> WHY its own file: both object adapters need it for `putStream` (the method resolves the
 * number of bytes stored), and neither adapter should import the other.
 */
export function byteCounter(): { stream: Transform; size(): number } {
  let size = 0;
  const stream = new Transform({
    transform(chunk: Buffer | string, _enc, done) {
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      done(null, chunk);
    },
  });
  return { stream, size: () => size };
}
