export function format(date) {
  return date.toISOString().slice(0, 10);
}

/** ISO week (`YYYY-Www`) of a YYYY-MM-DD day, in UTC. */
export function isoWeekOf(day) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const week = 1 + Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** ISO week of the local calendar day of `date`. */
export function isoWeek(date = new Date()) {
  const d = new Date(date);
  return isoWeekOf(format(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))));
}
