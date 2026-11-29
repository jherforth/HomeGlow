// Every N weeks on set weekdays (issue #401): "every other Sunday" for the
// cleaners who come fortnightly. Cron can't say it, having no week number and
// no memory of the last run, so the rhythm sits beside the crontab:
//
//   week_interval  2, 3 or 4 (NULL: every week, as before)
//   week_anchor    'YYYY-MM-DD', the Sunday of a week that counts
//
// A day counts when the crontab fires on it AND its week (Sunday to
// Saturday, as everywhere else) is a whole number of intervals from the
// anchor's week. Only a weekday crontab can have a rhythm (day of month and
// month both '*'), and only day-of and until-completed schedules: "again
// after done" has its own interval, and an any-day chore its own period.
// The client mirrors this in client/src/utils/choreDays.js.

const WEEK_INTERVALS = [2, 3, 4];
const RHYTHM_DURATIONS = new Set(['day-of', 'until-completed']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

const parseDay = (dateStr) => {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const formatDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The Sunday ('YYYY-MM-DD') of the week `dateStr` is in. */
function weekStartOf(dateStr) {
  const ms = parseDay(dateStr);
  return formatDay(ms - new Date(ms).getUTCDay() * DAY_MS);
}

/** Whole weeks from `fromDate`'s week to `toDate`'s; negative before it. */
function weeksBetween(fromDate, toDate) {
  return Math.round((parseDay(weekStartOf(toDate)) - parseDay(weekStartOf(fromDate))) / (7 * DAY_MS));
}

/** Whether a real calendar date. */
function isDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  return formatDay(parseDay(value)) === value;
}

/** Whether `dateStr`'s week counts for a schedule (true without a rhythm). */
function onRhythm(schedule, dateStr) {
  const every = Number(schedule?.week_interval);
  if (!WEEK_INTERVALS.includes(every) || !isDate(schedule.week_anchor)) return true;
  const weeks = weeksBetween(schedule.week_anchor, dateStr);
  return ((weeks % every) + every) % every === 0;
}

/** Whether a crontab names days of the week only (any day of month, any month). */
function isWeekdayCrontab(crontab) {
  const parts = String(crontab || '').trim().split(/\s+/);
  if (parts.length === 6) parts.shift();
  return parts.length === 5 && parts[2] === '*' && parts[3] === '*';
}

/** Whether a schedule of this crontab and duration may have a rhythm. */
const canHaveRhythm = (crontab, duration) => Boolean(crontab) && isWeekdayCrontab(crontab) && RHYTHM_DURATIONS.has(duration || 'day-of');

/**
 * A request's week_interval and week_anchor, checked against the crontab and
 * duration the schedule will have. `today` anchors a rhythm sent without one.
 * -> { value: { week_interval, week_anchor } } | { error }
 */
function normalizeWeekRhythm({ interval, anchor, crontab, duration, today }) {
  if (interval === undefined || interval === null || interval === '' || Number(interval) === 1) {
    return { value: { week_interval: null, week_anchor: null } };
  }
  const every = Number(interval);
  if (!WEEK_INTERVALS.includes(every)) {
    return { error: `week_interval must be one of ${WEEK_INTERVALS.join(', ')}, or null for every week.` };
  }
  if (!canHaveRhythm(crontab, duration)) {
    return { error: 'Every few weeks needs days of the week (day of month and month "*"), on a day-of or until-completed schedule.' };
  }
  if (anchor !== undefined && anchor !== null && anchor !== '' && !isDate(anchor)) {
    return { error: 'week_anchor must be a real date, YYYY-MM-DD.' };
  }
  return { value: { week_interval: every, week_anchor: weekStartOf(anchor || today) } };
}

module.exports = {
  WEEK_INTERVALS,
  weekStartOf,
  weeksBetween,
  onRhythm,
  isWeekdayCrontab,
  canHaveRhythm,
  normalizeWeekRhythm,
};
