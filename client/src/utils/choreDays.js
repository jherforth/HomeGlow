// One person's record for one chore, day by day: the chore card's 7-day row
// and the History dialog both read it, so the two can never disagree.
//
// Dates are the household's 'YYYY-MM-DD' strings, the same ones chore_history
// stores. Whether a chore was due on a date is a calendar question, so it is
// answered from the crontab's day fields alone, with no Date in any timezone.

import { CronExpressionParser } from 'cron-parser';

// Day states, as the row and the dialog draw them.
//   done      a completion was logged
//   missed    the midnight job logged a miss
//   open      due, nothing logged (misses aren't tracked for it, or no record)
//   today     due today and not done yet
//   vacation  inside the household's vacation dates, nothing logged
//   off       not due, or before the schedule existed

const pad = (n) => String(n).padStart(2, '0');

/** `dateStr` moved by `days`, as 'YYYY-MM-DD'. Pure calendar arithmetic, in UTC. */
export function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * Whether `crontab` fires on `dateStr`. Mirrors the server's cronFiresOnDate
 * by the calendar fields: month, and day of month or day of week (cron's OR
 * when both are restricted). A bad crontab is never due.
 */
export function cronFiresOn(crontab, dateStr) {
  let fields;
  try {
    ({ fields } = CronExpressionParser.parse(crontab));
  } catch {
    return false;
  }
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (!fields.month.values.includes(m)) return false;
  // Sunday is both 0 and 7 in cron.
  const dowMatch = fields.dayOfWeek.values.includes(weekday) || (weekday === 0 && fields.dayOfWeek.values.includes(7));
  const domMatch = fields.dayOfMonth.values.includes(d);
  const domAny = fields.dayOfMonth.isWildcard;
  const dowAny = fields.dayOfWeek.isWildcard;
  if (domAny && dowAny) return true;
  if (domAny) return dowMatch;
  if (dowAny) return domMatch;
  return domMatch || dowMatch;
}

// Every N weeks on set weekdays (issue #401), as the server has it
// (server/utils/weekRhythm.js): a schedule with week_interval 2, 3 or 4
// counts only in the weeks that are a whole number of intervals from the
// week of week_anchor. Weeks run Sunday to Saturday.
export const WEEK_INTERVALS = [2, 3, 4];
const dayMs = (key) => { const [y, m, d] = String(key).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d); };

/** The Sunday ('YYYY-MM-DD') of the week `dateStr` is in. */
export function weekStartKey(dateStr) {
  return addDays(String(dateStr).slice(0, 10), -new Date(dayMs(dateStr)).getUTCDay());
}

/** Whole weeks from `fromKey`'s week to `toKey`'s; negative before it. */
export function weeksBetweenKeys(fromKey, toKey) {
  return Math.round((dayMs(weekStartKey(toKey)) - dayMs(weekStartKey(fromKey))) / (7 * 86400000));
}

const isRhythm = (every, anchor) => WEEK_INTERVALS.includes(Number(every)) && /^\d{4}-\d{2}-\d{2}$/.test(String(anchor || ''));

/** Whether `dateStr`'s week counts for a schedule (true without a rhythm). */
export function onWeekRhythm(schedule, dateStr) {
  if (!isRhythm(schedule?.week_interval, schedule?.week_anchor)) return true;
  const every = Number(schedule.week_interval);
  const weeks = weeksBetweenKeys(schedule.week_anchor, dateStr);
  return ((weeks % every) + every) % every === 0;
}

/**
 * Whether a schedule is due on `dateStr`: its crontab fires that day, and
 * that week is one of its weeks. The server's scheduleFiresOnDate, which the
 * daily bonus and the misses use; every "is it due" here asks this.
 */
export function scheduleFiresOn(schedule, dateStr) {
  return cronFiresOn(schedule.crontab, dateStr) && onWeekRhythm(schedule, dateStr);
}

/** The Sunday `offset` weeks after the week of `todayKey`: a rhythm's anchor. */
export function rhythmAnchor(todayKey, offset = 0) {
  return addDays(weekStartKey(todayKey), 7 * (Number(offset) || 0));
}

/** How many weeks from this one the next week of a rhythm is: 0 for this week. */
export function rhythmOffset(todayKey, anchor, every) {
  if (!isRhythm(every, anchor)) return 0;
  const n = Number(every);
  return ((weeksBetweenKeys(todayKey, anchor) % n) + n) % n;
}

const STICKY_DURATIONS = ['until-completed', 'once-completed', 'any-day'];

/**
 * Whether the midnight job logs misses for this schedule: an assigned,
 * zero-clam chore that isn't a sticky (until/once-completed, any-day) one.
 * Mirrors the server's getTodaysRegularChoresForUser.
 */
export function missesTracked(schedule) {
  if (!schedule || !schedule.user_id) return false;
  if ((schedule.clam_value || 0) !== 0) return false;
  return !(schedule.crontab && STICKY_DURATIONS.includes(schedule.duration));
}

/**
 * Whether the schedule was due on `dateStr`, or null when that can't be told
 * from the schedule (sticky chores carry over between days). An any-day
 * chore's card is due on its last day only (server/services/anyDayChores.js).
 */
export function dueOn(schedule, dateStr) {
  if (schedule.crontab && STICKY_DURATIONS.includes(schedule.duration)) return null;
  if (schedule.parent_duration === 'any-day' && schedule.due_date) return dateStr === schedule.due_date;
  if (!schedule.crontab) return true;
  return scheduleFiresOn(schedule, dateStr);
}

/**
 * The household's date ('YYYY-MM-DD') of a stored timestamp such as
 * created_at, which is SQLite CURRENT_TIMESTAMP: UTC, no zone marker. Made at
 * 8 pm on a Saturday in Pacific time is that Saturday, not Sunday.
 */
export function localDateOf(timestamp, timeZone) {
  if (!timestamp) return null;
  const raw = String(timestamp);
  const created = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw.replace(' ', 'T')}Z`);
  if (Number.isNaN(created.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(created);
}

const createdOn = (schedule, timeZone) => localDateOf(schedule.created_at, timeZone);

function inVacation(vacation, dateStr) {
  if (!vacation || vacation.enabled !== true) return false;
  if (vacation.startDate && dateStr < vacation.startDate) return false;
  if (vacation.endDate && dateStr > vacation.endDate) return false;
  return true;
}

/** The history rows that belong to this person and this chore. */
export function rowsFor(rows, schedule, userId) {
  return (rows || []).filter((row) => Number(row.user_id) === Number(userId)
    && (row.chore_schedule_id === schedule.id
      || (schedule.chore_id != null && row.chore_id === schedule.chore_id)));
}

/**
 * The last `count` days for one person's chore, oldest first, ending today.
 * Each entry is { date, state }.
 */
export function choreDays({ rows, schedule, userId, today, count = 7, vacation = null, timeZone = undefined }) {
  const mine = rowsFor(rows, schedule, userId);
  const done = new Set(mine.filter((r) => r.kind === 'completion' || r.kind == null).map((r) => r.date));
  const missed = new Set(mine.filter((r) => r.kind === 'missed').map((r) => r.date));
  const since = createdOn(schedule, timeZone);

  const days = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = addDays(today, -i);
    let state;
    if (done.has(date)) state = 'done';
    else if (missed.has(date)) state = 'missed';
    else if (since && date < since) state = 'off';
    else if (inVacation(vacation, date)) state = 'vacation';
    else if (dueOn(schedule, date) !== true) state = 'off';
    else state = date === today ? 'today' : 'open';
    days.push({ date, state });
  }
  return days;
}

/**
 * Consecutive due days done, counting back from today. Today counts once done
 * and never breaks the run while still open; days off and vacation days are
 * skipped. `capped` is true when the run reaches the oldest day given.
 */
export function streakOf(days) {
  let run = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const { state } = days[i];
    if (state === 'done') run += 1;
    else if (state === 'today' || state === 'off' || state === 'vacation') continue;
    else return { run, capped: false };
  }
  return { run, capped: run > 0 };
}

/** Counts over `days`, for the dialog's summary line. */
export function summarize(days, rows, schedule, userId) {
  const first = days[0]?.date;
  const mine = rowsFor(rows, schedule, userId).filter((r) => !first || r.date >= first);
  const doneCount = days.filter((d) => d.state === 'done').length;
  const missedCount = days.filter((d) => d.state === 'missed').length;
  const clams = mine
    .filter((r) => r.kind === 'completion' || r.kind == null)
    .reduce((sum, r) => sum + (Number(r.clam_value) || 0), 0);
  const rate = doneCount + missedCount > 0 ? Math.round((doneCount / (doneCount + missedCount)) * 100) : null;
  return { doneCount, missedCount, clams, rate };
}
