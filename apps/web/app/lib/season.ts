/**
 * Seasonal edition calendar helpers (Beijing YYYY-MM-DD dates from @aihot/contracts/time).
 * The 2026 Christmas edition runs Dec 24–27 so holiday touches bloom across Christmas Eve,
 * Christmas Day and Boxing Day and retire cleanly afterward without leaving stale decor.
 */
export function isChristmasDay(day: string | null | undefined): boolean {
  if (!day || day.length < 10) return false;
  const mmdd = day.slice(5, 10);
  return mmdd >= "12-24" && mmdd <= "12-27";
}
