/**
 * Field-by-field rebuild of a code-map object (§10.4): the server runs it on every uploaded object
 * and re-hashes the result; the agent runs it before hashing, so an honest object is a fixed point.
 *
 * Contract (frozen, §19.3 item 4): `cleanObject(data) → { ok: true, value } | { ok: false, error }`.
 * The body lands in the engine commit that follows the contract.
 */

/** @returns {{ ok: true, value: object } | { ok: false, error: string }} */
export function cleanObject(data) {
  void data;
  return { ok: false, error: "the cleaner is not built yet" };
}
