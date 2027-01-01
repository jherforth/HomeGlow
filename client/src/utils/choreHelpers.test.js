import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';

const zones = vi.hoisted(() => ({ server: 'UTC' }));
vi.mock('./timezone.js', () => ({
    getServerTimezoneSync: () => zones.server,
}));

import { shouldShowChoreToday, convertDaysToCrontab, getDueDateStatus, formatDueDate, hasOutstandingBonusChore, canClaimBonusChore, claimUserIdsToSave, compareByKey, countsTowardDailyBonus, ringsToday, getTransferTargets, splitStars, parseSplitUserIds, parseSplitShares, isSplitSchedule, splitShareFor, splitShareDoneFor, splitHasTickedShare, splitHasTickedShareToday } from './choreHelpers.js';

// Issue #241: a follow-up counts toward the daily bonus from the day after it
// was handed out, as the server's getTodaysRegularChoresForUser does.
describe('countsTowardDailyBonus', () => {
    const today = '2026-10-08';

    it('counts a regular chore and not a bonus chore', () => {
        expect(countsTowardDailyBonus({ clam_value: 0 }, today)).toBe(true);
        expect(countsTowardDailyBonus({ clam_value: 5 }, today)).toBe(false);
    });

    it('does not count a follow-up on the day it appeared, then does', () => {
        expect(countsTowardDailyBonus({ clam_value: 0, triggered_on: today }, today)).toBe(false);
        expect(countsTowardDailyBonus({ clam_value: 0, triggered_on: '2026-10-07' }, today)).toBe(true);
    });

    it('never counts a bonus follow-up, whatever the day', () => {
        expect(countsTowardDailyBonus({ clam_value: 3, triggered_on: '2026-10-07' }, today)).toBe(false);
    });

    it('counts an any-day chore on its last day only', () => {
        const card = { clam_value: 0, parent_duration: 'any-day', due_date: '2026-10-10' };
        expect(countsTowardDailyBonus(card, today)).toBe(false);
        expect(countsTowardDailyBonus(card, '2026-10-10')).toBe(true);
        // Another sticky chore's card with a due date still counts every day.
        expect(countsTowardDailyBonus({ ...card, parent_duration: 'until-completed' }, today)).toBe(true);
    });

    it("doesn't count an any-day card made on its last day, that day", () => {
        // 8 pm Saturday 2026-10-10 in Pacific time is Sunday in UTC.
        const card = { clam_value: 0, parent_duration: 'any-day', due_date: '2026-10-10', created_at: '2026-10-11 03:00:00' };
        expect(countsTowardDailyBonus(card, '2026-10-10', 'America/Los_Angeles')).toBe(false);
        expect(countsTowardDailyBonus({ ...card, created_at: '2026-10-07 16:00:00' }, '2026-10-10', 'America/Los_Angeles')).toBe(true);
    });
});

describe('ringsToday', () => {
    const today = '2026-10-08';

    it("rings for today's chores, not a one-time chore due on a later day", () => {
        expect(ringsToday({ visible: 1, crontab: '0 0 * * *' }, today)).toBe(true);
        expect(ringsToday({ visible: 1, crontab: null, due_date: null }, today)).toBe(true);
        expect(ringsToday({ visible: 1, crontab: null, due_date: today }, today)).toBe(true);
        expect(ringsToday({ visible: 1, crontab: null, due_date: '2026-10-07' }, today)).toBe(true);
        // An any-day chore's card, due at the end of next year.
        expect(ringsToday({ visible: 1, crontab: null, due_date: '2027-12-31', parent_duration: 'any-day' }, today)).toBe(false);
        expect(ringsToday({ visible: 0, crontab: null, due_date: today }, today)).toBe(false);
    });
});

describe('choreHelpers utilities', () => {
    let consoleErrorSpy;

    beforeAll(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-01T12:00:00.000Z'));
    });

    afterAll(() => {
        vi.useRealTimers();
        consoleErrorSpy.mockRestore();
    });

    it('returns false for invisible schedules', () => {
        expect(shouldShowChoreToday({ visible: false, crontab: null })).toBe(false);
    });

    it('returns true for visible schedules without crontab', () => {
        expect(shouldShowChoreToday({ visible: true, crontab: null })).toBe(true);
    });

    it('returns true for daily crontab schedules', () => {
        expect(shouldShowChoreToday({ visible: true, crontab: '0 0 * * *' })).toBe(true);
    });

    it('returns false for malformed crontab strings', () => {
        expect(shouldShowChoreToday({ visible: true, crontab: 'invalid cron' })).toBe(false);
    });

    describe('snoozed_until', () => {
        // System time is frozen at 2026-05-01T12:00:00Z in beforeAll.
        it('hides a schedule snoozed into the future, even one-time schedules', () => {
            expect(shouldShowChoreToday({ visible: true, crontab: '0 0 * * *', snoozed_until: '2026-05-02T00:00:00.000Z' })).toBe(false);
            expect(shouldShowChoreToday({ visible: true, crontab: null, snoozed_until: '2026-05-02T00:00:00.000Z' })).toBe(false);
        });

        it('shows a schedule whose snooze has passed', () => {
            expect(shouldShowChoreToday({ visible: true, crontab: '0 0 * * *', snoozed_until: '2026-05-01T08:00:00.000Z' })).toBe(true);
        });

        it('ignores null/absent snoozed_until', () => {
            expect(shouldShowChoreToday({ visible: true, crontab: '0 0 * * *', snoozed_until: null })).toBe(true);
            expect(shouldShowChoreToday({ visible: true, crontab: '0 0 * * *' })).toBe(true);
        });
    });

    it('convertDaysToCrontab returns null for empty input', () => {
        expect(convertDaysToCrontab([])).toBe(null);
    });

    it('convertDaysToCrontab returns daily expression for all days', () => {
        expect(convertDaysToCrontab([
            'sunday',
            'monday',
            'tuesday',
            'wednesday',
            'thursday',
            'friday',
            'saturday',
        ])).toBe('0 0 * * *');
    });

    it('convertDaysToCrontab maps and sorts day values', () => {
        expect(convertDaysToCrontab(['friday', 'monday', 'sunday'])).toBe('0 0 * * 0,1,5');
    });

    describe('getDueDateStatus', () => {
        const today = '2026-05-01';

        it('returns none when there is no due date', () => {
            expect(getDueDateStatus(null, today, false)).toBe('none');
            expect(getDueDateStatus('', today, false)).toBe('none');
        });

        it('returns none when the chore is already completed', () => {
            expect(getDueDateStatus('2026-05-01', today, true)).toBe('none');
        });

        it('returns due when the due date is today', () => {
            expect(getDueDateStatus('2026-05-01', today, false)).toBe('due');
        });

        it('returns overdue when the due date is in the past', () => {
            expect(getDueDateStatus('2026-04-30', today, false)).toBe('overdue');
        });

        it('returns upcoming when the due date is in the future', () => {
            expect(getDueDateStatus('2026-05-09', today, false)).toBe('upcoming');
        });
    });

    describe('formatDueDate', () => {
        it('formats a valid date as a short label', () => {
            expect(formatDueDate('2026-07-03')).toBe('Jul 3');
        });

        it('passes through malformed input', () => {
            expect(formatDueDate('not-a-date')).toBe('not-a-date');
            expect(formatDueDate(null)).toBe('');
        });
    });
});

// Issue #403: a bonus chore can be offered to some people only.
describe('canClaimBonusChore', () => {
    it('offers a chore with no list to everyone', () => {
        expect(canClaimBonusChore({ clam_value: 2 }, 4)).toBe(true);
        expect(canClaimBonusChore({ clam_value: 2, claim_user_ids: null }, 4)).toBe(true);
    });

    it('offers a chore with a list only to those on it', () => {
        const schedule = { clam_value: 2, claim_user_ids: [3, 4] };
        expect(canClaimBonusChore(schedule, 3)).toBe(true);
        expect(canClaimBonusChore(schedule, 4)).toBe(true);
        expect(canClaimBonusChore(schedule, 5)).toBe(false);
    });

    it('offers a chore with an emptied list to nobody', () => {
        expect(canClaimBonusChore({ clam_value: 2, claim_user_ids: [] }, 4)).toBe(false);
    });

    it('ignores a list on a chore worth no points', () => {
        expect(canClaimBonusChore({ clam_value: 0, claim_user_ids: [3] }, 5)).toBe(true);
        expect(canClaimBonusChore({ claim_user_ids: [] }, 5)).toBe(true);
    });
});

describe('claimUserIdsToSave', () => {
    const people = [{ id: 1 }, { id: 2 }, { id: 3 }];

    it('saves none picked, or everyone picked, as everyone', () => {
        expect(claimUserIdsToSave([], people, { bonus: true, nobody: false })).toBeNull();
        expect(claimUserIdsToSave([3, 1, 2], people, { bonus: true, nobody: false })).toBeNull();
    });

    it('saves some picked as those people', () => {
        expect(claimUserIdsToSave([2, 3], people, { bonus: true, nobody: false })).toEqual([2, 3]);
        expect(claimUserIdsToSave([2], people, { bonus: true, nobody: true })).toEqual([2]);
    });

    it('keeps an emptied list as nobody until someone is picked', () => {
        expect(claimUserIdsToSave([], people, { bonus: true, nobody: true })).toEqual([]);
    });

    it('saves no list for a chore worth no points', () => {
        expect(claimUserIdsToSave([2], people, { bonus: false, nobody: false })).toBeNull();
        expect(claimUserIdsToSave([], people, { bonus: false, nobody: true })).toBeNull();
    });
});

describe('hasOutstandingBonusChore', () => {
    let consoleErrorSpy;

    beforeAll(() => {
        consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => { });
        vi.useFakeTimers();
        // 2026-09-06 is a Sunday (cron day-of-week 0).
        vi.setSystemTime(new Date('2026-09-06T12:00:00.000Z'));
    });

    afterAll(() => {
        vi.useRealTimers();
        consoleErrorSpy.mockRestore();
    });

    const TODAY = '2026-09-06';
    const bonus = (id, crontab) => ({ id, user_id: 4, visible: 1, clam_value: 1, crontab });
    const done = (id) => ({ chore_schedule_id: id, user_id: 4, date: TODAY, kind: 'completion' });

    it('does not block on a bonus chore that is not due today', () => {
        // Thursday-only chore, uncompleted, on a Sunday: nothing is outstanding.
        const schedules = [bonus(24, '0 0 * * 4')];
        expect(hasOutstandingBonusChore(schedules, [], 4, TODAY)).toBe(false);
    });

    it('blocks on a bonus chore that is due today and uncompleted', () => {
        const schedules = [bonus(13, '0 0 * * 0,1,3,4')];
        expect(hasOutstandingBonusChore(schedules, [], 4, TODAY)).toBe(true);
    });

    it('does not block once every bonus chore due today is complete', () => {
        // The reported case: due-today chores done, other weekdays' chores not.
        const schedules = [
            bonus(13, '0 0 * * 0,1,3,4'),
            bonus(36, '0 0 * * *'),
            bonus(24, '0 0 * * 4'),
            bonus(20, '0 0 * * 5'),
        ];
        expect(hasOutstandingBonusChore(schedules, [done(13), done(36)], 4, TODAY)).toBe(false);
    });

    it('ignores regular chores, which award no clams', () => {
        const regular = { id: 2, user_id: 4, visible: 1, clam_value: 0, crontab: '0 0 * * *' };
        expect(hasOutstandingBonusChore([regular], [], 4, TODAY)).toBe(false);
    });

    it('ignores another user\'s outstanding bonus chore', () => {
        const other = { id: 9, user_id: 3, visible: 1, clam_value: 1, crontab: '0 0 * * *' };
        expect(hasOutstandingBonusChore([other], [], 4, TODAY)).toBe(false);
    });

    it('ignores hidden schedules', () => {
        expect(hasOutstandingBonusChore([{ ...bonus(8, '0 0 * * *'), visible: 0 }], [], 4, TODAY)).toBe(false);
    });

    it('treats a one-off schedule with no crontab as due today', () => {
        expect(hasOutstandingBonusChore([bonus(41, null)], [], 4, TODAY)).toBe(true);
    });

    it('blocks on a split share open today', () => {
        // A split schedule is unassigned, but the person in it is holding
        // a share until they tick it.
        const split = { id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: [4, 3], split_shares: [3, 3] };
        expect(hasOutstandingBonusChore([split], [], 4, TODAY)).toBe(true);
    });

    it('does not block once the person ticked their split share', () => {
        const split = { id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: [4, 3], split_shares: [3, 3] };
        expect(hasOutstandingBonusChore([split], [done(50)], 4, TODAY)).toBe(false);
    });

    it('does not block on a split share the server says is done, even with no history row', () => {
        // A share ticked yesterday: today's history does not see it, but the
        // server attaches split_done_user_ids, so the person is free again.
        const split = { id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: [4, 3], split_shares: [3, 3], split_done_user_ids: [4] };
        expect(hasOutstandingBonusChore([split], [], 4, TODAY)).toBe(false);
    });

    it('still blocks when only the other person ticked their split share', () => {
        const split = { id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: [4, 3], split_shares: [3, 3], split_done_user_ids: [3] };
        expect(hasOutstandingBonusChore([split], [], 4, TODAY)).toBe(true);
    });

    it('does not block a person who is not in the split', () => {
        const split = { id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: [3, 2], split_shares: [3, 3] };
        expect(hasOutstandingBonusChore([split], [], 4, TODAY)).toBe(false);
    });
});

describe('split helpers', () => {
    const split = (userIds, shares) => ({ id: 50, user_id: null, visible: 1, clam_value: 6, crontab: null, split_user_ids: userIds, split_shares: shares });

    it('parses split user ids from an array or a JSON string', () => {
        expect(parseSplitUserIds([4, 3])).toEqual([4, 3]);
        expect(parseSplitUserIds('[4, 3]')).toEqual([4, 3]);
        expect(parseSplitUserIds(null)).toBeNull();
        expect(parseSplitUserIds(undefined)).toBeNull();
        expect(parseSplitUserIds('')).toBeNull();
        expect(parseSplitUserIds('not json')).toBeNull();
        expect(parseSplitUserIds(4)).toBeNull();
        expect(parseSplitUserIds([])).toBeNull();
    });

    it('drops bad ids and dedupes, and gives up when none are left', () => {
        expect(parseSplitUserIds([4, 'x', 0, -1, 4, 3])).toEqual([4, 3]);
        expect(parseSplitUserIds(['x', 0])).toBeNull();
    });

    it('parses split shares from an array or a JSON string', () => {
        expect(parseSplitShares([4, 3])).toEqual([4, 3]);
        expect(parseSplitShares('[4, 3]')).toEqual([4, 3]);
        expect(parseSplitShares(null)).toBeNull();
        expect(parseSplitShares('not json')).toBeNull();
    });

    it('refuses shares with a bad entry rather than misaligning them', () => {
        expect(parseSplitShares([4, 'x'])).toBeNull();
        expect(parseSplitShares([4, -1])).toBeNull();
    });

    it('recognises a split schedule and nothing else', () => {
        expect(isSplitSchedule(split([4, 3], [3, 3]))).toBe(true);
        expect(isSplitSchedule(split('[4, 3]', '[3, 3]'))).toBe(true);
        expect(isSplitSchedule({ ...split([4, 3], [3, 3]), split_user_ids: null })).toBe(false);
        expect(isSplitSchedule({ id: 1, user_id: 4 })).toBe(false);
        expect(isSplitSchedule(null)).toBe(false);
    });

    it('hands each person their own share', () => {
        const schedule = split([4, 3], [4, 3]);
        expect(splitShareFor(schedule, 4)).toBe(4);
        expect(splitShareFor(schedule, 3)).toBe(3);
        expect(splitShareFor(schedule, 2)).toBeNull();
        expect(splitShareFor({ ...schedule, split_user_ids: null }, 4)).toBeNull();
    });

    it('refuses a share when the lists do not line up', () => {
        expect(splitShareFor(split([4, 3], [4]), 4)).toBeNull();
        expect(splitShareFor(split([4, 3], [4, 'x']), 4)).toBeNull();
    });

    it('says a split is locked once any share is ticked today', () => {
        const schedule = split([4, 3], [4, 3]);
        const today = '2026-09-06';
        const ticked = (userId, date = today, kind = 'completion') => ({ chore_schedule_id: 50, user_id: userId, date, kind });
        expect(splitHasTickedShareToday(schedule, [], today)).toBe(false);
        expect(splitHasTickedShareToday(schedule, [ticked(4)], today)).toBe(true);
        expect(splitHasTickedShareToday(schedule, [ticked(3)], today)).toBe(true);
        // Another day's tick, or a row that is not a completion, locks nothing.
        expect(splitHasTickedShareToday(schedule, [ticked(4, '2026-09-05')], today)).toBe(false);
        expect(splitHasTickedShareToday(schedule, [ticked(4, today, 'missed')], today)).toBe(false);
        // A tick on another chore, or a schedule that is not split, is not a lock.
        expect(splitHasTickedShareToday(schedule, [{ ...ticked(4), chore_schedule_id: 51 }], today)).toBe(false);
        expect(splitHasTickedShareToday({ ...schedule, split_user_ids: null }, [ticked(4)], today)).toBe(false);
        expect(splitHasTickedShareToday(null, [ticked(4)], today)).toBe(false);
    });

    it('says a share is done per person, from the server list when present', () => {
        const schedule = split([4, 3], [4, 3]);
        const today = '2026-09-06';
        const ticked = (userId, date = today, kind = 'completion') => ({ chore_schedule_id: 50, user_id: userId, date, kind });
        // The server's list is the whole answer: a share ticked yesterday
        // still reads as done, and the other person's share as open.
        const done = { ...schedule, split_done_user_ids: [4] };
        expect(splitShareDoneFor(done, 4, [], today)).toBe(true);
        expect(splitShareDoneFor(done, 3, [], today)).toBe(false);
        expect(splitHasTickedShare(done, [], today)).toBe(true);
        expect(splitHasTickedShare({ ...schedule, split_done_user_ids: [] }, [], today)).toBe(false);
        // Without the list — an older server — today's history decides.
        expect(splitShareDoneFor(schedule, 4, [ticked(4)], today)).toBe(true);
        expect(splitShareDoneFor(schedule, 4, [ticked(4, '2026-09-05')], today)).toBe(false);
        expect(splitShareDoneFor(schedule, 4, [], today)).toBe(false);
        expect(splitHasTickedShare(schedule, [ticked(3)], today)).toBe(true);
        expect(splitHasTickedShare(schedule, [], today)).toBe(false);
        // Not a split, or nobody in it, is never done or locked.
        expect(splitShareDoneFor({ ...schedule, split_user_ids: null }, 4, [ticked(4)], today)).toBe(false);
        expect(splitShareDoneFor(schedule, 2, [ticked(4)], today)).toBe(false);
    });
});

describe('compareByKey', () => {
    // The title column's key, which is what both tables sort by default.
    const byTitle = r => String(r?.title ?? '');
    const sorted = (rows, keyOf = byTitle, direction = 'asc') =>
        [...rows].sort((a, b) => compareByKey(a, b, keyOf, direction)).map(r => r.title);

    it('orders rows alphabetically regardless of the order they arrive in', () => {
        expect(sorted([
            { id: 3, title: 'Walk the dog' },
            { id: 1, title: 'Dishes' },
            { id: 2, title: 'Make bed' },
        ])).toEqual(['Dishes', 'Make bed', 'Walk the dog']);
    });

    it('folds case so one chore does not sort into a second alphabet', () => {
        expect(sorted([
            { id: 1, title: 'banana' },
            { id: 2, title: 'Apple' },
            { id: 3, title: 'Cherry' },
        ])).toEqual(['Apple', 'banana', 'Cherry']);
    });

    it('folds accents', () => {
        expect(sorted([
            { id: 1, title: 'Zebra' },
            { id: 2, title: 'Émile' },
            { id: 3, title: 'Edward' },
        ])).toEqual(['Edward', 'Émile', 'Zebra']);
    });

    it('breaks ties on id so equal titles keep a deterministic order', () => {
        const rows = [
            { id: 9, title: 'Dishes' },
            { id: 2, title: 'dishes' },
            { id: 5, title: 'DISHES' },
        ];
        const ids = (rs, direction) =>
            [...rs].sort((a, b) => compareByKey(a, b, byTitle, direction)).map(r => r.id);
        expect(ids(rows, 'asc')).toEqual([2, 5, 9]);
        // Same set, different arrival order, same result.
        expect(ids([...rows].reverse(), 'asc')).toEqual([2, 5, 9]);
        // The tie-break is not reversed, so flipping the column does not
        // reshuffle rows whose keys are equal.
        expect(ids(rows, 'desc')).toEqual([2, 5, 9]);
    });

    it('does not throw on a missing or null title', () => {
        expect(sorted([
            { id: 2, title: null },
            { id: 1, title: 'Dishes' },
            { id: 3 },
        ])).toEqual([null, undefined, 'Dishes']);
    });

    it('sorts numeric-leading titles as text, not as numbers', () => {
        expect(sorted([
            { id: 1, title: '10 minutes of reading' },
            { id: 2, title: '2 loads of laundry' },
        ])).toEqual(['10 minutes of reading', '2 loads of laundry']);
    });

    it('reverses on desc', () => {
        expect(sorted([
            { id: 1, title: 'Dishes' },
            { id: 2, title: 'Make bed' },
            { id: 3, title: 'Walk the dog' },
        ], byTitle, 'desc')).toEqual(['Walk the dog', 'Make bed', 'Dishes']);
    });

    it('compares numeric keys by value, not as text', () => {
        // '10' sorts before '9' as a string; the clams column must not.
        const byClams = r => Number(r?.clam_value ?? 0);
        expect(sorted([
            { id: 1, title: 'ten', clam_value: 10 },
            { id: 2, title: 'nine', clam_value: 9 },
            { id: 3, title: 'zero', clam_value: 0 },
        ], byClams)).toEqual(['zero', 'nine', 'ten']);
    });

    it('treats a zero count as a real value rather than a missing one', () => {
        // Ascending by the schedules column is how you find chores nobody is
        // scheduled for, so 0 has to lead rather than be swept to the end.
        const byCount = r => Number(r?.count ?? 0);
        expect(sorted([
            { id: 1, title: 'two', count: 2 },
            { id: 2, title: 'none', count: 0 },
        ], byCount)).toEqual(['none', 'two']);
    });

    it('sorts rows with no value last in both directions', () => {
        // Next Occurrence: a one-time task and an unparseable crontab have no
        // occurrence at all, and must not lead when you ask for the soonest.
        const byNext = r => r?.next ?? null;
        const rows = [
            { id: 1, title: 'later', next: 200 },
            { id: 2, title: 'one-time', next: null },
            { id: 3, title: 'soonest', next: 100 },
        ];
        expect(sorted(rows, byNext, 'asc')).toEqual(['soonest', 'later', 'one-time']);
        expect(sorted(rows, byNext, 'desc')).toEqual(['later', 'soonest', 'one-time']);
    });

    it('orders rows that are all missing a value by id', () => {
        const byNext = r => r?.next ?? null;
        expect(sorted([
            { id: 7, title: 'seven' },
            { id: 3, title: 'three' },
        ], byNext)).toEqual(['three', 'seven']);
    });
});

// A display whose browser is in another time zone than the household still
// shows the household's day: the server counts chores, and the daily bonus,
// on that date (fork issue #68).
describe('shouldShowChoreToday across time zones', () => {
    const browserTz = process.env.TZ;
    const MONDAY_ONLY = { visible: true, crontab: '0 0 * * 1' };

    afterEach(() => {
        vi.useRealTimers();
        zones.server = 'UTC';
        if (browserTz === undefined) delete process.env.TZ; else process.env.TZ = browserTz;
    });

    const at = (iso, browser, server) => {
        process.env.TZ = browser;
        zones.server = server;
        vi.useFakeTimers();
        vi.setSystemTime(new Date(iso));
    };

    it('a browser west of the household follows the household into Monday', () => {
        // Monday 03:00 in UTC is still Sunday evening in Los Angeles.
        at('2026-10-19T03:00:00Z', 'America/Los_Angeles', 'UTC');
        expect(shouldShowChoreToday(MONDAY_ONLY)).toBe(true);
    });

    it('a browser west of the household does not show Monday chores on Sunday', () => {
        // Sunday 20:00 in UTC; Los Angeles is Sunday too, the household is Sunday.
        at('2026-10-18T20:00:00Z', 'America/Los_Angeles', 'UTC');
        expect(shouldShowChoreToday(MONDAY_ONLY)).toBe(false);
    });

    it('a browser behind a household in Tokyo follows Tokyo', () => {
        // Sunday 16:00 UTC is Monday 01:00 in Tokyo.
        at('2026-10-18T16:00:00Z', 'UTC', 'Asia/Tokyo');
        expect(shouldShowChoreToday(MONDAY_ONLY)).toBe(true);
    });

    it('a browser east of the household waits for the household day', () => {
        // Monday 01:00 in Tokyo is Sunday 16:00 in UTC, the household's zone.
        at('2026-10-18T16:00:00Z', 'Asia/Tokyo', 'UTC');
        expect(shouldShowChoreToday(MONDAY_ONLY)).toBe(false);
    });
});

describe('getTransferTargets', () => {
  const users = [
    { id: 1, username: 'Emmett' },
    { id: 2, username: 'Brynn' },
    { id: 3, username: 'Calla' },
  ];
  const BONUS = 'Unassigned (Bonus chore)';

  it('offers every other real user plus the bonus pool for an assigned chore', () => {
    const targets = getTransferTargets(users, 1, BONUS, { clam_value: 2 });
    expect(targets.map((t) => t.id)).toEqual([2, 3, 0]);
    expect(targets[2]).toEqual({ id: 0, username: BONUS, isBonus: true });
    expect(targets.slice(0, 2).every((t) => !t.isBonus)).toBe(true);
  });

  it('offers no bonus row for a bonus chore (user_id null or 0)', () => {
    expect(getTransferTargets(users, null, BONUS).map((t) => t.id)).toEqual([1, 2, 3]);
    expect(getTransferTargets(users, 0, BONUS).map((t) => t.id)).toEqual([1, 2, 3]);
  });

  it('still offers the bonus pool when the assignee is the only real user', () => {
    expect(getTransferTargets([users[0]], 1, BONUS, { clam_value: 2 })).toEqual([{ id: 0, username: BONUS, isBonus: true }]);
  });

  it('leaves out people a bonus chore is not offered to, but keeps the pool', () => {
    const schedule = { clam_value: 2, claim_user_ids: [1, 3] };
    expect(getTransferTargets(users, 1, BONUS, schedule).map((t) => t.id)).toEqual([3, 0]);
    expect(getTransferTargets(users, null, BONUS, schedule).map((t) => t.id)).toEqual([1, 3]);
    expect(getTransferTargets(users, 1, BONUS, { clam_value: 2, claim_user_ids: [] }).map((t) => t.id)).toEqual([0]);
    expect(getTransferTargets(users, 1, BONUS, { clam_value: 0, claim_user_ids: [1] }).map((t) => t.id)).toEqual([2, 3]);
  });

  it('keeps a chore worth nothing out of the pool', () => {
    expect(getTransferTargets(users, 1, BONUS, { clam_value: 0 }).map((t) => t.id)).toEqual([2, 3]);
    expect(getTransferTargets([users[0]], 1, BONUS, { clam_value: 0 })).toEqual([]);
  });

  it('never lists id 0 as a real user, even if the users list contains it', () => {
    const targets = getTransferTargets([{ id: 0, username: 'Bonus' }, ...users], 2, BONUS, { clam_value: 2 });
    expect(targets.filter((t) => t.id === 0)).toEqual([{ id: 0, username: BONUS, isBonus: true }]);
  });
});

describe('splitStars', () => {
  it('splits evenly when the total divides', () => {
    expect(splitStars(10, 2)).toEqual([5, 5]);
    expect(splitStars(9, 3)).toEqual([3, 3, 3]);
    expect(splitStars(4, 4)).toEqual([1, 1, 1, 1]);
  });

  it('gives the leftover Stars one each to the first people', () => {
    expect(splitStars(7, 2)).toEqual([4, 3]);
    expect(splitStars(10, 3)).toEqual([4, 3, 3]);
    expect(splitStars(11, 3)).toEqual([4, 4, 3]);
    expect(splitStars(1, 2)).toEqual([1, 0]);
  });

  it('always hands out exactly the total', () => {
    for (const total of [0, 1, 2, 5, 7, 10, 13]) {
      for (const count of [1, 2, 3, 4, 5]) {
        const shares = splitStars(total, count);
        expect(shares).toHaveLength(count);
        expect(shares.reduce((sum, share) => sum + share, 0)).toBe(total);
      }
    }
  });

  it('returns no shares without people', () => {
    expect(splitStars(10, 0)).toEqual([]);
    expect(splitStars(10, -1)).toEqual([]);
  });
});
