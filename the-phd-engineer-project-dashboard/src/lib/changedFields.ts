/**
 * The fields of a form that the person changed, trimmed: the body of its PATCH.
 *
 * >>> RULE: a form that edits something Claude or another computer can change too sends these and no others.
 * It may have been open for an hour. Sending every field put old words back over newer ones that nobody
 * had looked at (#card1430).
 */
export function changedFields<K extends string>(before: Record<K, string>, now: Record<K, string>): Partial<Record<K, string>> {
  return Object.fromEntries((Object.keys(now) as K[]).filter((k) => now[k].trim() !== before[k].trim()).map((k) => [k, now[k].trim()])) as Partial<Record<K, string>>;
}
