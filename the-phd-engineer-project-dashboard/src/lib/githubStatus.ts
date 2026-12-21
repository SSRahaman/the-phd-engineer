export type GithubStatus = {
  id: string;
  state: "active" | "invalid" | "expired" | "unknown";
  checkedAt: string;
  expiresAt: string | null;
};

export const DAY = 86_400_000;
export const REMINDER_DAYS = 7;

// Keep the deadline authoritative even while the last check is cached or GitHub is unavailable.
export function deadline(status: GithubStatus, now: number) {
  const left = status.expiresAt ? Date.parse(status.expiresAt) - now : Infinity;
  const state = left <= 0 ? "expired" : status.state;
  const due = state !== "invalid" && left > 0 && left <= REMINDER_DAYS * DAY;
  return { state, due, left };
}
