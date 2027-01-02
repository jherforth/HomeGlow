import { describe, expect, it } from 'vitest';
import {
  arrange, askSheet, askSource, conditionMet, normalizeTakeovers, popoverBudgetLeftMs,
  popoverOpenGuard, popoverPlace, popoverVisibleExpired, popoverVisibleMs,
  prunePopoverLedger, stepRules, withAsk, withoutWaitingPopovers,
  POPOVER_BUDGET_MS, POPOVER_BUDGET_WINDOW_MS, POPOVER_MAX_MS, POPOVER_MIN_STRETCH_MS,
  POPOVER_RAPID_GAP_MS,
} from './takeovers.js';

const grill = { id: 'g', widget: 'plugin:Grill.html', entity: 'climate.pit_boss', op: 'is_not', state: 'off', level: 'high', place: 'bottom', seconds: 0 };
const door = { id: 'd', widget: 'plugin:ha-front-door.html', entity: 'binary_sensor.doorbell', op: 'is', state: 'on', level: 'urgent', place: 'bottom', seconds: 30 };

describe('normalizeTakeovers', () => {
  it('keeps whole rules and fills defaults', () => {
    const out = normalizeTakeovers([grill, { ...grill, id: 'g' }, { id: 'x', widget: '../etc', entity: 'a.b', state: 'on' }, { id: 'y', widget: 'calendar', entity: 'a.b', state: 'on', level: 'loud' }]);
    expect(out.map((r) => r.id)).toEqual(['g', 'y']);
    expect(out[1]).toMatchObject({ level: 'high', place: 'bottom', op: 'is', seconds: 0, enabled: true });
  });
});

describe('conditionMet', () => {
  it('is and is not, never on unknown', () => {
    expect(conditionMet(grill, { 'climate.pit_boss': { state: 'heat' } })).toBe(true);
    expect(conditionMet(grill, { 'climate.pit_boss': { state: 'off' } })).toBe(false);
    expect(conditionMet(grill, { 'climate.pit_boss': { state: 'unavailable' } })).toBe(false);
    expect(conditionMet(grill, {})).toBe(false);
  });
});

describe('stepRules', () => {
  it('starts when the condition turns on, and a timed one ends', () => {
    const rules = normalizeTakeovers([grill, door]);
    const on = { 'climate.pit_boss': { state: 'heat' }, 'binary_sensor.doorbell': { state: 'on' } };
    let step = stepRules(rules, on, {}, 1000);
    expect(step.live.map((x) => x.rule.id)).toEqual(['g', 'd']);
    step = stepRules(rules, on, step.memory, 31000);
    expect(step.live.map((x) => x.rule.id)).toEqual(['g']);
    // The bell again: off, then on, starts over.
    step = stepRules(rules, { ...on, 'binary_sensor.doorbell': { state: 'off' } }, step.memory, 32000);
    step = stepRules(rules, on, step.memory, 33000);
    expect(step.live.find((x) => x.rule.id === 'd').since).toBe(33000);
  });

  it('forgets nothing while Home Assistant is away', () => {
    const rules = normalizeTakeovers([grill]);
    const on = { 'climate.pit_boss': { state: 'heat' } };
    let step = stepRules(rules, on, {}, 1000);
    const away = stepRules(rules, null, step.memory, 4000);
    expect(away.live).toEqual([]);
    expect(away.memory).toEqual(step.memory);
    // Back, still on: the same start, so no second chime and a ✕ holds.
    step = stepRules(rules, on, away.memory, 7000);
    expect(step.live[0].since).toBe(1000);
  });
});

describe('withAsk', () => {
  it('the same ask again changes nothing', () => {
    const first = withAsk({}, 'plugin:grill.html', 'urgent', undefined, 1000);
    expect(first['plugin:grill.html']).toEqual({ level: 'urgent', size: undefined, at: 1000 });
    expect(withAsk(first, 'plugin:grill.html', 'urgent', undefined, 5000)).toBe(first);
  });
  it('a new level starts again; a new size keeps its start', () => {
    const first = withAsk({}, 'w', 'high', 'half', 1000);
    expect(withAsk(first, 'w', 'urgent', 'half', 2000).w.at).toBe(2000);
    expect(withAsk(first, 'w', 'high', 'full', 3000).w).toEqual({ level: 'high', size: 'full', at: 1000 });
  });
  it('null drops the ask', () => {
    expect(withAsk({ w: { level: 'urgent', at: 1 } }, 'w', null, undefined, 2)).toEqual({});
    const none = {};
    expect(withAsk(none, 'w', null, undefined, 2)).toBe(none);
  });
});

describe('arrange', () => {
  const c = (key, level, place, since = 0) => ({ key, level, place, since });

  it('shares the screen, the less important one moving to the free half', () => {
    expect(arrange([c('grill', 'high', 'top'), c('door', 'urgent', 'top')])).toEqual({ full: null, top: 'door', bottom: 'grill', anchored: null, waiting: [] });
  });

  it('gives the whole screen to the most important, others wait', () => {
    expect(arrange([c('grill', 'urgent', 'full'), c('door', 'high', 'bottom')])).toEqual({ full: 'grill', top: null, bottom: null, anchored: null, waiting: ['door'] });
  });

  it('a full one that isn\'t first takes a half', () => {
    expect(arrange([c('grill', 'high', 'full'), c('door', 'urgent', 'bottom')])).toMatchObject({ bottom: 'door', top: 'grill' });
  });

  it('a third waits; pinned shows urgent only', () => {
    expect(arrange([c('a', 'normal', 'top'), c('b', 'normal', 'top', 1), c('x', 'normal', 'bottom', 2)]).waiting).toEqual(['x']);
    expect(arrange([c('a', 'high', 'top'), c('b', 'urgent', 'bottom')], { pinned: true })).toMatchObject({ top: null, bottom: 'b' });
  });
});

describe('askSheet', () => {
  it('a quiet ask opens in the rule half at its own level', () => {
    expect(askSheet({ level: 'normal', size: 'half' }, grill)).toEqual({ level: 'normal', place: 'bottom' });
    expect(askSheet({ level: 'high', size: undefined }, { ...grill, place: 'top' })).toEqual({ level: 'high', place: 'top' });
    // Half means half even when the rule itself wants the whole screen.
    expect(askSheet({ level: 'normal', size: 'half' }, { ...grill, place: 'full' })).toEqual({ level: 'normal', place: 'bottom' });
  });
  it('urgent still fills the screen unless it keeps to its half', () => {
    expect(askSheet({ level: 'urgent', size: undefined }, grill)).toEqual({ level: 'urgent', place: 'full' });
    expect(askSheet({ level: 'urgent', size: 'full' }, grill)).toEqual({ level: 'urgent', place: 'full' });
    expect(askSheet({ level: 'urgent', size: 'half' }, grill)).toEqual({ level: 'urgent', place: 'bottom' });
  });
  it('a quiet ask can still ask for the whole screen', () => {
    expect(askSheet({ level: 'normal', size: 'full' }, grill)).toEqual({ level: 'normal', place: 'full' });
  });
  it('a declared popover is clamped to its half and to normal, even asking high/full', () => {
    const declared = { place: 'bottom', popover: true };
    expect(askSheet({ level: 'normal', size: 'half' }, declared)).toEqual({ level: 'normal', place: 'bottom' });
    // 'high' buys a declaration-only ask no priority over rules or sheets.
    expect(askSheet({ level: 'high', size: 'full' }, declared)).toEqual({ level: 'normal', place: 'bottom' });
    expect(askSheet({ level: 'normal', size: undefined }, { place: 'top', popover: true })).toEqual({ level: 'normal', place: 'top' });
  });
  it('an urgent sheet preempts a quiet one, which waits', () => {
    const quiet = { key: 'list', ...askSheet({ level: 'normal', size: 'half' }, grill), since: 1000 };
    const ring = { key: 'ring', ...askSheet({ level: 'urgent', size: 'full' }, grill), since: 2000 };
    expect(arrange([quiet, ring])).toMatchObject({ full: 'ring', waiting: ['list'] });
  });
});

describe('askSource', () => {
  // The wall bug: a consolidated widget with an urgent full-screen
  // rule (Party) and an anchored popover declaration tapped its call
  // log open quietly and got the rule's bottom sheet, because the
  // rule swallowed every ask. Quiet declared asks ride the
  // declaration; urgent still rides the rule.
  const party = { ...grill, level: 'urgent', place: 'full' };
  it('a quiet declared ask grows in place even when a rule names the plugin', () => {
    const source = askSource({ level: 'normal', size: 'half' }, party, 'anchored');
    expect(source).toEqual({ place: 'anchored', popover: true });
    expect(askSheet({ level: 'normal', size: 'half' }, source)).toEqual({ level: 'normal', place: 'anchored' });
    expect(askSource({ level: 'high', size: 'full' }, party, 'bottom')).toEqual({ place: 'bottom', popover: true });
  });
  it('urgent still rides the rule, declaration or not', () => {
    expect(askSource({ level: 'urgent', size: 'full' }, party, 'anchored')).toEqual({ place: 'full', popover: false });
    expect(askSource({ level: 'urgent', size: 'half' }, grill, 'anchored')).toEqual({ place: 'bottom', popover: false });
  });
  it('no declaration keeps the old rule path; neither grants nothing', () => {
    expect(askSource({ level: 'normal', size: 'half' }, grill, undefined)).toEqual({ place: 'bottom', popover: false });
    expect(askSource({ level: 'normal', size: 'half' }, null, 'anchored')).toEqual({ place: 'anchored', popover: true });
    expect(askSource({ level: 'urgent', size: 'full' }, null, 'anchored')).toBeNull();
    expect(askSource({ level: 'normal', size: 'half' }, null, undefined)).toBeNull();
  });
});

describe('popoverPlace', () => {
  it('reads the declaration, defaulting to anchored (grow in place)', () => {
    expect(popoverPlace({ popover: {} })).toBe('anchored');
    expect(popoverPlace({ popover: { place: 'anchored' } })).toBe('anchored');
    expect(popoverPlace({ popover: { place: 'bottom' } })).toBe('bottom');
    expect(popoverPlace({ popover: { place: 'top' } })).toBe('top');
  });
  it('no declaration, no popover', () => {
    expect(popoverPlace(null)).toBe(null);
    expect(popoverPlace({})).toBe(null);
    expect(popoverPlace({ popover: true })).toBe(null);
    expect(popoverPlace({ popover: null })).toBe(null);
    expect(popoverPlace({ popover: [] })).toBe(null);
    expect(popoverPlace({ popover: { place: 'full' } })).toBe(null);
    expect(popoverPlace({ popover: { position: 'top' } })).toBe(null);
  });
});

describe('popover caps', () => {
  const sheet = (key, since = 0) => ({ key, level: 'normal', place: 'bottom', since, popover: true });

  it('one declared sheet at a time; the rest wait', () => {
    const a = sheet('a');
    const b = { ...sheet('b', 1), place: 'top' };
    expect(arrange([a, b])).toEqual({ full: null, top: null, bottom: 'a', anchored: null, waiting: ['b'] });
    // A rule sheet can still share the other half.
    const rule = { key: 'r', level: 'high', place: 'top', since: 2 };
    expect(arrange([a, rule])).toMatchObject({ bottom: 'a', top: 'r' });
  });

  it('the anti-flicker gap holds declared sheets only, never rules', () => {
    const rule = { key: 'r', level: 'normal', place: 'top', since: 2 };
    expect(arrange([sheet('a'), rule], { popoverGap: true }))
      .toEqual({ full: null, top: 'r', bottom: null, anchored: null, waiting: ['a'] });
  });

  it('an anchored popover grows in place, taking no half', () => {
    const a = { ...sheet('a'), place: 'anchored' };
    expect(arrange([a])).toEqual({ full: null, top: null, bottom: null, anchored: 'a', waiting: [] });
    // A rule sheet preempts it (they would overlap); it waits to return.
    const rule = { key: 'r', level: 'normal', place: 'bottom', since: 1 };
    expect(arrange([a, rule])).toMatchObject({ bottom: 'r', anchored: null, waiting: ['a'] });
    // Urgent full preempts it too.
    const urgent = { key: 'door', level: 'urgent', place: 'full', since: 2 };
    expect(arrange([a, urgent])).toMatchObject({ full: 'door', anchored: null, waiting: ['a'] });
    // askSheet clamps a declared anchored ask to normal/anchored.
    expect(askSheet({ level: 'high', size: 'full' }, { place: 'anchored', popover: true }))
      .toEqual({ level: 'normal', place: 'anchored' });
  });

  it('a declared sheet never outranks a rule by asking high', () => {
    const declared = { key: 'list', ...askSheet({ level: 'high', size: 'half' }, { place: 'bottom', popover: true }), since: 0, popover: true };
    const rule = { key: 'grill', level: 'normal', place: 'bottom', since: 1 };
    // Both normal: the earlier ask keeps its half, the rule takes the other.
    expect(arrange([declared, rule])).toMatchObject({ bottom: 'list', top: 'grill' });
    const urgent = { key: 'door', level: 'urgent', place: 'full', since: 2 };
    expect(arrange([declared, urgent])).toMatchObject({ full: 'door', waiting: ['list'] });
  });

  it('only visible time counts: waiting and preemption burn no budget', () => {
    // Shown 10s, preempted by urgent for 10 minutes, shown again: the
    // ledger banks only the stretches on screen.
    const ledger = { segments: [[0, 10_000]], since: 610_000 };
    expect(popoverVisibleMs(ledger, 620_000)).toBe(20_000);
    expect(popoverVisibleExpired(ledger, 620_000)).toBe(false);
    // A sheet that never got on screen has spent nothing, however old
    // its ask is.
    expect(popoverVisibleMs({ segments: [], since: null }, 10_000_000)).toBe(0);
    expect(popoverVisibleExpired({ segments: [], since: null }, 10_000_000)).toBe(false);
  });

  it('the rolling budget is a soft cap: a fresh ask always gets its minute', () => {
    // Two banked stretches totalling the budget minus 5s, then a
    // re-ask (a person tapping again after an auto-close): the banked
    // time still counts, but the new stretch is guaranteed its
    // minimum before the spent budget closes it — never a dead button.
    const banked = POPOVER_BUDGET_MS - 5000;
    const ledger = { segments: [[0, banked / 2], [banked / 2, banked]], since: banked };
    expect(popoverBudgetLeftMs(ledger, banked)).toBe(5000);
    expect(popoverVisibleExpired(ledger, banked + 5000)).toBe(false);
    expect(popoverVisibleExpired(ledger, banked + POPOVER_MIN_STRETCH_MS - 1)).toBe(false);
    expect(popoverVisibleExpired(ledger, banked + POPOVER_MIN_STRETCH_MS)).toBe(true);
    // The banked time still leaves the window eventually.
    expect(popoverBudgetLeftMs(ledger, POPOVER_BUDGET_WINDOW_MS - 1)).toBeLessThanOrEqual(0);
    const later = prunePopoverLedger({ ...ledger, since: null }, POPOVER_BUDGET_WINDOW_MS + POPOVER_BUDGET_MS);
    expect(popoverBudgetLeftMs(later, POPOVER_BUDGET_WINDOW_MS + POPOVER_BUDGET_MS)).toBe(POPOVER_BUDGET_MS);
  });

  it('one visible stretch auto-closes at the cap even with budget to spare', () => {
    const ledger = { segments: [], since: 1000 };
    expect(popoverVisibleExpired(ledger, 1000 + POPOVER_MAX_MS - 1)).toBe(false);
    expect(popoverVisibleExpired(ledger, 1000 + POPOVER_MAX_MS)).toBe(true);
  });

  it('a later tap after ✕ reopens; only a rapid reopen earns a pause', () => {
    const guard = { dismissedAt: 10_000, opens: [9000], blockedUntil: 0 };
    expect(popoverOpenGuard(guard, 15_000)).toEqual({ allow: true, blockedUntil: 0 });
    const rapid = popoverOpenGuard(guard, 11_000);
    expect(rapid).toEqual({ allow: false, blockedUntil: 11_000 + POPOVER_RAPID_GAP_MS });
    // The pause holds, then lifts.
    expect(popoverOpenGuard({ ...guard, blockedUntil: rapid.blockedUntil }, 12_500).allow).toBe(false);
    expect(popoverOpenGuard({ ...guard, blockedUntil: rapid.blockedUntil }, rapid.blockedUntil).allow).toBe(true);
  });

  it('a fifth open inside the burst window earns the same pause', () => {
    const guard = { dismissedAt: 10_000, opens: [0, 3000, 6000, 9000], blockedUntil: 0 };
    expect(popoverOpenGuard(guard, 14_500).allow).toBe(false);
    // Ordinary tap-open-close-reopen stays under the burst cap.
    expect(popoverOpenGuard({ ...guard, opens: [0, 7000] }, 14_500).allow).toBe(true);
    // Opens that aged out of the window no longer count.
    expect(popoverOpenGuard(guard, 20_000)).toEqual({ allow: true, blockedUntil: 0 });
  });

  it('the newest declared ask supersedes older waiting ones, not the sheet showing', () => {
    const requests = {
      'plugin:a.html': { level: 'normal', at: 0 },
      'plugin:b.html': { level: 'normal', at: 1 },
      'plugin:c.html': { level: 'high', at: 2 },
      'plugin:ruled.html': { level: 'normal', at: 3 },
    };
    const declaredOnly = new Set(['plugin:a.html', 'plugin:b.html', 'plugin:c.html']);
    const out = withoutWaitingPopovers(
      requests, 'plugin:c.html', new Set(['plugin:a.html']), declaredOnly);
    expect(Object.keys(out).sort()).toEqual(['plugin:a.html', 'plugin:c.html', 'plugin:ruled.html']);
    // Nothing waiting: the same object back.
    expect(withoutWaitingPopovers(out, 'plugin:c.html', new Set(['plugin:a.html']), declaredOnly)).toBe(out);
  });
});
