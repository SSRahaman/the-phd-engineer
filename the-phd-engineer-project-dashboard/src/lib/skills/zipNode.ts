import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { Deflate, Inflate } from "./zip";

/**
 * The Node side of zip.ts: the two functions that touch `node:zlib`.
 *
 * >>> WHY `maxOutputLength`: it makes zlib stop the moment the output passes the size the .zip
 * declared, instead of filling memory first and checking afterwards. That is the defence against
 * a small file that unpacks to gigabytes.
 */
export const inflateRaw: Inflate = (data, maxOutput) => {
  // zlib refuses a limit of 0, so an entry that claims to be empty is allowed one byte — and then
  // fails the size check in readZipEntry if it really produced one.
  const out = inflateRawSync(data, { maxOutputLength: Math.max(1, maxOutput) });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
};

export const deflateRaw: Deflate = (data) => {
  const out = deflateRawSync(data, { level: 6 });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
};
