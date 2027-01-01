import { getServerTimezoneSync } from './timezone.js';
import { scheduleFiresOn, localDateOf } from './choreDays.js';

// Whether a chore is on today's list. "Today" is the household's date (the
// server's time zone), not the browser's: a display in another zone must
// show the same chores as the server counts for the daily bonus. The
// crontab is matched on that date's calendar fields, and a schedule repeating
// every few weeks on its weeks only (issue #401), as the server's
// scheduleFiresOnDate and the history row's scheduleFiresOn do.
export function shouldShowChoreToday(schedule, today = getTodayDateString()) {
  if (!schedule.visible) {
    return false;
  }

  // Snoozed chores stay hidden until the snooze passes (ISO UTC comparison,
  // mirrors the server's daily-bonus filtering).
  if (schedule.snoozed_until && new Date(schedule.snoozed_until) > new Date()) {
    return false;
  }

  if (!schedule.crontab) {
    return true;
  }

  return scheduleFiresOn(schedule, today);
}

/**
 * True when `userId` still has a bonus chore outstanding for today, which is
 * what blocks claiming another one.
 *
 * A bonus chore is one with clam_value > 0 (a regular chore is clam_value 0 —
 * the same test the server uses). Only chores actually DUE today count: a
 * Monday-only bonus chore is not outstanding on a Sunday, so it must not block
 * a claim. Due-ness comes from shouldShowChoreToday, the same predicate the
 * widget renders with, so the gate and the list can never disagree.
 */
/**
 * Whether a chore counts toward the daily bonus today: a regular (zero-clam)
 * chore, unless it is a follow-up handed out today. A follow-up can arrive at
 * 9 pm, so it counts from the next day (issue #241). An any-day chore
 * counts on its period's last day only (its card's due date), and not even
 * then if its card was made that day, for the same reason. Mirrors the
 * server's getTodaysRegularChoresForUser, so the widget and the bonus agree.
 */
export function countsTowardDailyBonus(schedule, today = getTodayDateString(), timeZone = getServerTimezoneSync()) {
  if ((schedule.clam_value || 0) !== 0) return false;
  if (schedule.parent_duration === 'any-day' && schedule.due_date
    && (schedule.due_date !== today || localDateOf(schedule.created_at, timeZone) === today)) return false;
  return !(schedule.triggered_on && schedule.triggered_on === today);
}

/**
 * Whether a chore's due-time sound rings today: it's on today's list and not
 * a one-time chore due on a later day (an any-day chore's card is due on its
 * period's last day, though it's on the list all period).
 */
export function ringsToday(schedule, today = getTodayDateString()) {
  if (!shouldShowChoreToday(schedule, today)) return false;
  return !(!schedule.crontab && schedule.due_date && String(schedule.due_date).slice(0, 10) > today);
}

export function hasOutstandingBonusChore(schedules, history, userId, today) {
  return schedules
    .filter((schedule) => {
      // A split share open today counts the same as an assigned bonus
      // chore: the person is holding it until they tick their own share.
      const inSplit = isSplitSchedule(schedule) && parseSplitUserIds(schedule.split_user_ids)?.includes(Number(userId));
      return (schedule.user_id === userId || inSplit)
        && (schedule.clam_value || 0) > 0
        && shouldShowChoreToday(schedule, today);
    })
    .some((schedule) => {
      // A split share is done once the member ticks it — on or after the
      // split's claim date, which the server attaches as
      // split_done_user_ids, so a share ticked yesterday does not block
      // a claim tomorrow (issue #407).
      const inSplit = isSplitSchedule(schedule) && parseSplitUserIds(schedule.split_user_ids)?.includes(Number(userId));
      if (inSplit) return !splitShareDoneFor(schedule, userId, history, today);
      return !history.some((entry) => entry.chore_schedule_id === schedule.id
        && entry.user_id === userId
        && entry.date === today);
    });
}

// A split bonus chore (issue #407) rides on the one pool schedule as two
// parallel lists, modelled on prize_offers.split_user_ids: `split_user_ids`
// who shares it and `split_shares` how many Stars each gets, in the same
// order. NULL is not split. Both parse leniently: a stored value that is
// not a list of ids / shares is treated as no split.
export function parseSplitUserIds(stored) {
  if (stored === null || stored === undefined || stored === '') return null;
  let list = stored;
  if (typeof stored === 'string') {
    try { list = JSON.parse(stored); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const ids = [...new Set(list.filter((id) => Number.isInteger(id) && id > 0))];
  return ids.length > 0 ? ids : null;
}

export function parseSplitShares(stored) {
  if (stored === null || stored === undefined || stored === '') return null;
  let list = stored;
  if (typeof stored === 'string') {
    try { list = JSON.parse(stored); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const shares = list.filter((share) => Number.isInteger(share) && share >= 0);
  return shares.length === list.length ? shares : null;
}

export function isSplitSchedule(schedule) {
  return parseSplitUserIds(schedule?.split_user_ids) !== null;
}

// The Stars a person earns for ticking a schedule: their share of a split,
// or null when it is not split (or they are not in it).
export function splitShareFor(schedule, userId) {
  const ids = parseSplitUserIds(schedule?.split_user_ids);
  if (ids === null) return null;
  const index = ids.indexOf(Number(userId));
  if (index === -1) return null;
  const shares = parseSplitShares(schedule.split_shares);
  if (shares === null || shares.length !== ids.length) return null;
  return shares[index];
}

// Whether a split member's share is done (issue #407): the server attaches
// the members whose share is done (`split_done_user_ids`, a completion on
// or after the split's claim date), so a share ticked yesterday still reads
// as done tomorrow. Without it — an older server — fall back to today's
// history, which is all the dashboard fetches.
export function splitShareDoneFor(schedule, userId, history, today = getTodayDateString()) {
  if (!isSplitSchedule(schedule)) return false;
  if (Array.isArray(schedule.split_done_user_ids)) return schedule.split_done_user_ids.includes(Number(userId));
  return history.some((entry) => entry.chore_schedule_id === schedule.id
    && entry.user_id === userId
    && entry.kind === 'completion'
    && entry.date === today);
}

// Whether any share of a split has been ticked (issue #407): the split is
// locked once a share is ticked, so the dashboard hides Transfer for it.
// Reads the server's `split_done_user_ids` when present, so a share ticked
// yesterday still locks the split tomorrow; without it, falls back to
// today's history.
export function splitHasTickedShare(schedule, history, today = getTodayDateString()) {
  if (!isSplitSchedule(schedule)) return false;
  if (Array.isArray(schedule.split_done_user_ids)) return schedule.split_done_user_ids.length > 0;
  return splitHasTickedShareToday(schedule, history, today);
}

// Whether any share of a split has been ticked today (issue #407): the
// split is locked once a share is ticked, so the dashboard hides Transfer
// for it. `history` is today's history rows; a tick from an earlier day is
// invisible here, which is what `splitHasTickedShare` (above, reading the
// server's `split_done_user_ids`) is for.
export function splitHasTickedShareToday(schedule, history, today = getTodayDateString()) {
  if (!isSplitSchedule(schedule)) return false;
  return history.some((entry) => entry.chore_schedule_id === schedule.id
    && entry.kind === 'completion'
    && entry.date === today);
}

/**
 * Whether a bonus chore is offered to `userId` (issue #403): whether they
 * may claim it from the pool, or be handed it with Transfer. A schedule
 * carries its chore's `claim_user_ids`: null is everyone, a list is those
 * people, and an empty list is nobody (the people it was for were deleted).
 * Only a chore worth points has a list that counts. The server applies the
 * same rule to a claim and to a transfer.
 */
export function canClaimBonusChore(schedule, userId) {
  const offeredTo = schedule?.claim_user_ids;
  if (!Array.isArray(offeredTo) || !(schedule.clam_value > 0)) return true;
  return offeredTo.includes(userId);
}

/**
 * The chore dialog's "Who can take this" picker as the `claim_user_ids` to
 * save. `picked` is the ids ticked and `people` everyone who could be.
 * Without points there is no list. None picked is everyone (null), and so
 * is everyone picked. `nobody` is the dialog still showing a list emptied
 * by deleting people: saved untouched, it stays nobody ([]).
 */
export function claimUserIdsToSave(picked, people, { bonus, nobody }) {
  if (!bonus) return null;
  if (picked.length === 0) return nobody ? [] : null;
  if (people.every((person) => picked.includes(person.id))) return null;
  return picked;
}

/**
 * Splitting a bonus chore's Stars among `count` people: the base share is
 * the floor of the total over the people, and the leftover Stars go one
 * each to the first people in the order given — 10 over 2 is [5, 5], 7
 * over 2 is [4, 3], 10 over 3 is [4, 3, 3]. The server runs the same
 * rule (index.js splitStars), so the picker shows exactly what the
 * split will assign. Returns one amount per person, in selection order.
 */
export function splitStars(total, count) {
  if (!Number.isInteger(count) || count < 1) return [];
  const base = Math.floor(total / count);
  const remainder = total % count;
  return Array.from({ length: count }, (_, i) => base + (i < remainder ? 1 : 0));
}

export function getTodayDateString() {
  const tz = getServerTimezoneSync();
  const today = new Date();
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(today);
}

export function convertDaysToCrontab(daysArray) {
  if (!daysArray || daysArray.length === 0) {
    return null;
  }

  const dayMap = {
    'sunday': '0',
    'monday': '1',
    'tuesday': '2',
    'wednesday': '3',
    'thursday': '4',
    'friday': '5',
    'saturday': '6'
  };

  if (daysArray.length === 7) {
    return '0 0 * * *';
  }

  const dayNumbers = daysArray.map(day => dayMap[day.toLowerCase()]).sort();
  return `0 0 * * ${dayNumbers.join(',')}`;
}

// Urgency status for a chore's calendar due date (issue #97).
// Compares 'YYYY-MM-DD' strings lexicographically (valid for ISO dates).
// Returns: 'none' (no date / already completed), 'upcoming' (before due day),
// 'due' (due today), or 'overdue' (past due).
export function getDueDateStatus(dueDate, todayStr = getTodayDateString(), completed = false) {
  if (!dueDate || completed) {
    return 'none';
  }
  if (dueDate === todayStr) {
    return 'due';
  }
  return dueDate < todayStr ? 'overdue' : 'upcoming';
}

// Formats a 'YYYY-MM-DD' string as a short, locale-friendly label (e.g. 'Jul 3').
export function formatDueDate(dueDate) {
  if (typeof dueDate !== 'string') return '';
  const parts = dueDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return dueDate;
  const [year, month, day] = parts;
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return dueDate;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * When a history row was actually recorded, for display beside the row's own
 * date. The two usually agree, and repeating the date in every row would be
 * noise — so the date is shown only when it differs, which is exactly the case
 * a reader would otherwise misread: a chore dated yesterday but checked off
 * after midnight.
 *
 * Rendered in the server's timezone, not the viewer's, so the time cannot
 * contradict the date column beside it when a phone is travelling.
 *
 * Returns '' for a missing or unparseable value; callers render a placeholder
 * rather than a wrong time.
 */
export function formatLoggedAt(createdAt, rowDate, locale = undefined) {
  if (!createdAt) return '';
  const logged = new Date(createdAt);
  if (Number.isNaN(logged.getTime())) return '';

  const timeZone = getServerTimezoneSync();
  const time = logged.toLocaleTimeString(locale, { timeZone, hour: 'numeric', minute: '2-digit' });

  const loggedDate = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(logged);

  if (!rowDate || loggedDate === rowDate) return time;

  const dayLabel = logged.toLocaleDateString(locale, { timeZone, month: 'short', day: 'numeric' });
  return `${dayLabel}, ${time}`;
}

/**
 * Compare two rows by a column's sort key, for the chore admin tables.
 *
 * `GET /api/chores` and `GET /api/chore-schedules` declare no `ORDER BY`, so
 * rows arrive in whatever order SQLite's plan yields, which is insertion order
 * in practice. That is fine for a handful of chores and unreadable once a
 * household has thirty, so both tables sort client side and let a header click
 * re-sort.
 *
 * `keyOf` maps a row to the value the column sorts on, which is deliberately
 * not what the cell draws: Next Occurrence renders a formatted date, and
 * comparing those as text would order "Apr" before "Jan".
 *
 * Numbers compare numerically. Everything else goes through `localeCompare`
 * with case and accents folded (`sensitivity: 'base'`), so "Dishes" and
 * "dishes" sort together instead of splitting into two alphabets.
 *
 * A `null` key means the row has no value for this column at all, which is
 * different from having a low one. Those rows sort last in *both* directions:
 * flipping the arrow to find the soonest occurrence should not march the
 * schedules that have no occurrence to the top. Next Occurrence is the only
 * column that produces one, since a missing title folds to `''` and an
 * unassigned schedule still reads "Unassigned".
 *
 * `id` breaks every tie and is never reversed, which keeps the order
 * deterministic rather than leaning on the sort being stable over an input
 * order that is itself unspecified, and means toggling the direction on a
 * column full of equal values does not reshuffle those rows.
 */
export function compareByKey(a, b, keyOf, direction = 'asc', locale = undefined) {
  const ka = keyOf(a);
  const kb = keyOf(b);

  const aMissing = ka === null || ka === undefined;
  const bMissing = kb === null || kb === undefined;
  if (aMissing || bMissing) {
    if (!(aMissing && bMissing)) return aMissing ? 1 : -1;
    return Number(a?.id ?? 0) - Number(b?.id ?? 0);
  }

  const byKey = typeof ka === 'number' && typeof kb === 'number'
    ? ka - kb
    : String(ka).localeCompare(String(kb), locale, { sensitivity: 'base' });

  const signed = direction === 'desc' ? -byKey : byKey;
  if (signed !== 0) return signed;
  return Number(a?.id ?? 0) - Number(b?.id ?? 0);
}

// Whether a chore can go to the bonus pool: a bonus is worth something extra,
// so only one worth points can. The server refuses the rest.
export function canBeBonusChore(chore) {
  return Number(chore?.clam_value) > 0;
}

// The message for a save the server refused over that rule, in the
// household's language, or null for any other error.
export function bonusRuleError(error, t) {
  switch (error?.response?.data?.code) {
    case 'BONUS_NEEDS_POINTS': return t('chores:schedules.bonusNeedsPoints');
    case 'BONUS_IN_POOL': return t('chores:schedules.bonusInPool');
    default: return null;
  }
}

// Transfer targets for the widget's Transfer dialog: every real user except
// the current assignee, plus the bonus pool when the chore is currently
// assigned to someone. User id 0 is the bonus pool, not a person, so it is
// never a "real user" target — but an assigned chore worth points can go back to
// it, which the dialog previously never offered (its list filtered id 0
// out, and the widget's users list never contains it). A bonus chore has no
// one to hand back to, so it gets no bonus row. With `schedule`, a bonus
// chore offered to some people only leaves everyone else out (issue #403);
// it can still go back to the pool.
export function getTransferTargets(users, currentUserId, bonusLabel, schedule) {
  const targets = users.filter((u) => u.id !== 0 && u.id !== currentUserId && canClaimBonusChore(schedule, u.id));
  if (currentUserId && canBeBonusChore(schedule)) targets.push({ id: 0, username: bonusLabel, isBonus: true });
  return targets;
}
