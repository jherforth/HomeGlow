import { describe, it, expect, vi, afterEach } from 'vitest';

// The household's today, which "starting this week" counts from.
const clock = vi.hoisted(() => ({ today: '2026-12-02' })); // a Wednesday
vi.mock('./timezone.js', () => ({ getServerTimezoneSync: () => 'UTC' }));
vi.mock('./choreHelpers.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getTodayDateString: () => clock.today };
});

import { weekStartKey, weeksBetweenKeys, onWeekRhythm, scheduleFiresOn, rhythmAnchor, rhythmOffset, dueOn } from './choreDays.js';
import { shouldShowChoreToday } from './choreHelpers.js';
import {
  weekTiming,
  timingOfSchedule,
  scheduleFieldsForTiming,
  compareTimings,
  groupSchedulesForUser,
  timingFallsOn,
  calendarWeek,
} from './choreScheduleGroups.js';
import { WIZARD_START, wizardTiming } from '../components/ScheduleWizard.jsx';

// Issue #401: chores every N weeks on set weekdays. Sundays in this file:
// Nov 29, Dec 6, Dec 13, Dec 20, Dec 27 2026.
const everyOtherSunday = { crontab: '0 0 * * 0', duration: 'day-of', week_interval: 2, week_anchor: '2026-11-29' };

afterEach(() => { clock.today = '2026-12-02'; });

describe('the rule', () => {
  it('finds the Sunday of a week, and whole weeks between two dates', () => {
    expect(weekStartKey('2026-12-02')).toBe('2026-11-29');
    expect(weekStartKey('2026-11-29')).toBe('2026-11-29');
    expect(weekStartKey('2026-12-05')).toBe('2026-11-29');
    expect(weeksBetweenKeys('2026-11-29', '2026-12-13')).toBe(2);
    expect(weeksBetweenKeys('2026-12-13', '2026-11-30')).toBe(-2);
    // Across a year end.
    expect(weeksBetweenKeys('2026-12-27', '2027-01-10')).toBe(2);
  });

  it('counts the anchor week and every other one, before and after it', () => {
    const due = ['2026-11-15', '2026-11-29', '2026-12-13', '2026-12-27', '2027-01-10'];
    const off = ['2026-11-22', '2026-12-06', '2026-12-20', '2027-01-03'];
    for (const day of due) expect(scheduleFiresOn(everyOtherSunday, day), day).toBe(true);
    for (const day of off) expect(scheduleFiresOn(everyOtherSunday, day), day).toBe(false);
    // Only on its weekday, of course.
    expect(scheduleFiresOn(everyOtherSunday, '2026-11-30')).toBe(false);
  });

  it('every 3 weeks, on several days of the week', () => {
    const s = { crontab: '0 0 * * 1,4', week_interval: 3, week_anchor: '2026-11-29' };
    expect(['2026-11-30', '2026-12-03', '2026-12-21', '2026-12-24'].every((d) => scheduleFiresOn(s, d))).toBe(true);
    expect(['2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17'].some((d) => scheduleFiresOn(s, d))).toBe(false);
  });

  it('without a rhythm, or with a broken one, a schedule is every week', () => {
    for (const s of [
      { crontab: '0 0 * * 0' },
      { crontab: '0 0 * * 0', week_interval: 2, week_anchor: null },
      { crontab: '0 0 * * 0', week_interval: 7, week_anchor: '2026-11-29' },
    ]) {
      expect(onWeekRhythm(s, '2026-12-06')).toBe(true);
      expect(scheduleFiresOn(s, '2026-12-06')).toBe(true);
    }
  });

  it('turns "starting next week" into an anchor, and an anchor back into it', () => {
    expect(rhythmAnchor('2026-12-02', 0)).toBe('2026-11-29');
    expect(rhythmAnchor('2026-12-02', 1)).toBe('2026-12-06');
    expect(rhythmOffset('2026-12-02', '2026-11-29', 2)).toBe(0);
    expect(rhythmOffset('2026-12-02', '2026-12-06', 2)).toBe(1);
    // An old anchor: Jan 11 is 46 weeks before Nov 29, so the same fortnight;
    // Jan 4 is 47 weeks before, so the other one.
    expect(rhythmOffset('2026-12-02', '2026-01-11', 2)).toBe(0);
    expect(rhythmOffset('2026-12-02', '2026-01-04', 2)).toBe(1);
    // Every 3 weeks from Jan 11: Dec 13 (48 weeks on) is next, 2 weeks away.
    expect(rhythmOffset('2026-12-02', '2026-01-11', 3)).toBe(2);
  });
});

describe('due today, and the 7-day row', () => {
  it('shows the chore on its weeks only', () => {
    const visible = { ...everyOtherSunday, visible: 1 };
    expect(shouldShowChoreToday(visible, '2026-12-13')).toBe(true);
    expect(shouldShowChoreToday(visible, '2026-12-06')).toBe(false);
  });

  it('is due on its weeks only, so the off weeks are "off", not missed', () => {
    const assigned = { ...everyOtherSunday, user_id: 3, clam_value: 0 };
    expect(dueOn(assigned, '2026-12-13')).toBe(true);
    expect(dueOn(assigned, '2026-12-06')).toBe(false);
  });
});

describe('timings', () => {
  it('a rhythm is part of the timing, and of its key, by phase', () => {
    const a = weekTiming([0], 2, '2026-11-29');
    const sameWeeks = weekTiming([0], 2, '2026-01-11'); // the same weeks, an older anchor
    const otherWeeks = weekTiming([0], 2, '2026-12-06');
    expect(a).toMatchObject({ kind: 'week', days: [0], every: 2, anchor: '2026-11-29' });
    expect(a.key).toBe(sameWeeks.key);
    expect(a.key).not.toBe(otherWeeks.key);
    expect(a.key).not.toBe(weekTiming([0]).key);
    // Every week stays as it was.
    expect(weekTiming([0], 1, '2026-11-29')).toEqual(weekTiming([0]));
  });

  it('reads a schedule\'s rhythm, and writes it back', () => {
    const timing = timingOfSchedule(everyOtherSunday);
    expect(timing).toMatchObject({ kind: 'week', every: 2, anchor: '2026-11-29' });
    expect(scheduleFieldsForTiming(timing)).toEqual({
      crontab: '0 0 * * 0', duration: 'day-of', interval: null, week_interval: 2, week_anchor: '2026-11-29',
    });
  });

  it('moving a fortnightly chore to another kind of timing takes the rhythm away', () => {
    const monthly = timingOfSchedule({ crontab: '0 0 15 * *', duration: 'day-of' });
    expect(scheduleFieldsForTiming(monthly, everyOtherSunday)).toMatchObject({ week_interval: null, week_anchor: null });
    expect(scheduleFieldsForTiming(weekTiming([0]), everyOtherSunday)).toMatchObject({ week_interval: null, week_anchor: null });
  });

  it('groups every week before every other week, and opposite weeks apart', () => {
    const schedules = [
      { id: 1, user_id: 3, title: 'B', ...everyOtherSunday },
      { id: 2, user_id: 3, title: 'A', crontab: '0 0 * * 0', duration: 'day-of' },
      { id: 3, user_id: 3, title: 'C', crontab: '0 0 * * 0', duration: 'day-of', week_interval: 2, week_anchor: '2026-12-06' },
      { id: 4, user_id: 3, title: 'D', crontab: '0 9 * * 0', duration: 'day-of', week_interval: 2, week_anchor: '2025-11-30' },
    ];
    const groups = groupSchedulesForUser(schedules, 3);
    // Every week first; the two fortnights are separate groups.
    expect(groups[0].schedules.map((s) => s.id)).toEqual([2]);
    expect(groups.slice(1).map((g) => g.schedules.map((s) => s.id)).sort()).toEqual([[1, 4], [3]]);
    expect(compareTimings(weekTiming([0]), weekTiming([0], 2, '2026-11-29'))).toBeLessThan(0);
  });

  it('falls on a date only in its weeks', () => {
    const timing = weekTiming([0], 2, '2026-11-29');
    expect(timingFallsOn(timing, new Date(2026, 11, 13))).toBe(true);
    expect(timingFallsOn(timing, new Date(2026, 11, 6))).toBe(false);
  });

  it('the board calendar marks only the weeks it is due', () => {
    const groups = groupSchedulesForUser([{ id: 1, chore_id: 9, user_id: 3, title: 'Cleaners', visible: 1, created_at: '2026-11-01 00:00:00', ...everyOtherSunday }], 3);
    const dates = (start) => Array.from({ length: 7 }, (_, i) => {
      const d = new Date(`${start}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      return d.toISOString().slice(0, 10);
    });
    const onWeek = calendarWeek({ groups, dates: dates('2026-12-13'), today: '2026-12-02' });
    const offWeek = calendarWeek({ groups, dates: dates('2026-12-06'), today: '2026-12-02' });
    expect(onWeek.days[0].items.map((i) => i.state)).toEqual(['planned']);
    expect(offWeek.days.every((day) => day.items.length === 0)).toBe(true);
  });
});

describe('the wizard', () => {
  it('every week is as before; every 2 weeks starts this week or next', () => {
    const base = { ...WIZARD_START, how: 'days', days: [0] };
    expect(wizardTiming(base)).toEqual(weekTiming([0]));
    expect(wizardTiming({ ...base, every: 2, offset: 0 })).toMatchObject({ every: 2, anchor: '2026-11-29' });
    expect(wizardTiming({ ...base, every: 2, offset: 1 })).toMatchObject({ every: 2, anchor: '2026-12-06' });
    expect(wizardTiming({ ...base, every: 4, offset: 3 })).toMatchObject({ every: 4, anchor: '2026-12-20' });
  });
});
