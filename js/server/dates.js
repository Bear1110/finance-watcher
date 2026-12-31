// 'YYYY-MM-DD' dates and months: arithmetic on the text itself, no imports, so any module can use it.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** A real day from 1970 on: a year being typed (0202-…) isn't one. */
export const isDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s) || s < '1970') return false;
  const [y, m, d] = s.split('-').map(Number); // no Date round trip: 績效 checks thousands of dates
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
};

export const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; // m is 1-based
export const daysInMonth = (y, m) => new Date(y, m, 0).getDate(); // m is 1-based

/** Add n days to a date (UTC arithmetic). */
export const addDays = (date, n) => addDate(date, 0, 0, n);

/** Add years/months/days to a date string; overflow normalizes like Date (UTC). */
export function addDate(date, years, months, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y + years, m - 1 + months, d + days)).toISOString().slice(0, 10);
}

/** Whole days between two dates. */
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
export const weekday = (date) => new Date(date + 'T00:00:00Z').getUTCDay();

/** A date's month as one running number, so months can be subtracted and compared; monthOf turns it back into 'YYYY-MM'. */
export const monthIndex = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
export const monthOf = (i) => ymd(Math.floor(i / 12), (i % 12) + 1, 1).slice(0, 7);

/** The month i months before today's: [y, m (1-based), 'YYYY-MM']. */
export function monthBack(today, i) {
  const n = monthIndex(today) - i;
  return [Math.floor(n / 12), (n % 12) + 1, monthOf(n)];
}
