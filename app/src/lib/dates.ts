/** Dates as people say them (S-213): "Thu 10 Dec", with the year only when it is not this one; today and tomorrow by name. */
export function friendlyDate(iso: string, now: Date = new Date()): string {
  const date = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  const today = new Date(`${now.toLocaleDateString('en-CA')}T12:00:00`);
  const days = Math.round((date.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) }).replace(',', '');
}

/** Whole days from today to a date (negative when it has passed), on the learner's own calendar. */
export function daysUntil(iso: string, now: Date = new Date()): number {
  return Math.round((Date.parse(`${iso.slice(0, 10)}T12:00:00`) - Date.parse(`${now.toLocaleDateString('en-CA')}T12:00:00`)) / 86_400_000);
}

/** A course's short name: its code when the title starts with one ("CS 301: Operating systems" → "CS 301"), else the title, cut when long. */
export function courseShort(title: string): string {
  const code = title.match(/^\s*([A-Za-z]{2,6}[ -]?\d{2,4}[A-Za-z]?)\b/);
  if (code) return code[1]!.replace(/\s+/g, ' ');
  const head = title.split(/\s*[:(–—|]\s*|\s+-\s+/)[0]!.trim();
  return head.length <= 28 ? head : `${head.slice(0, 26).trimEnd()}…`;
}

/** "CS 301 midterm": the course's short name, then the exam (lower case unless it is a name of its own). */
export const examName = (course: string, exam: string) => {
  const short = courseShort(course);
  if (exam.toLowerCase().includes(short.toLowerCase())) return exam;
  return `${short} ${/^(Midterm|Final|Quiz|Exam|Test)\b/.test(exam) ? exam.charAt(0).toLowerCase() + exam.slice(1) : exam}`;
};

/** S-226: how far off a date is: "in 12 days", "tomorrow", "today", "yesterday", "3 days ago". */
export function countdown(iso: string, now: Date = new Date()): string {
  const days = daysUntil(iso, now);
  if (Number.isNaN(days)) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/** "in 11 days", "tomorrow", "today"; a past exam says when it was. */
export const examWhen = (date: string | null): string => {
  if (!date) return '';
  const days = daysUntil(date);
  return days < 0 ? friendlyDate(date) : days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
};
