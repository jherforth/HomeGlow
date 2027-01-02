// Takeovers: a widget that takes over part of the wall when something needs
// you (the grill is on, someone's at the door), then hands it back.
//
// Each display keeps its rules with its modes (device settings,
// displayModes.takeovers): "show <widget> when <entity> is <state>", how
// important it is, where it goes (top half, bottom half, the whole screen)
// and how long it stays. Home Assistant decides when a rule is on; once a
// widget is showing, a plugin can raise it (HomeGlow.attention('urgent'),
// food at target) or close it (HomeGlow.attention(null)). A plugin that
// declares "popover" in its manifest can also open quietly itself
// (attention('normal', { size: 'half' }) — a call log tapped open) on
// displays it's assigned to: no chime, no wake. By default it grows in
// place from its own grid spot ("place": "anchored" — same width,
// downward, the same element so the plugin never reloads); a plugin
// can still ask for a half-screen sheet ("bottom"/"top") instead.
// Loud and full-screen stay with rules, the household's opt-in to be
// interrupted.
//
// Two can share the screen, one per half. If both want the same half, the
// less important one takes the other half; one that wants the whole screen
// gets it when it's the most important. While a mode is pinned only urgent
// takeovers show.
//
// Pure, for tests; hooks/useTakeovers.js runs it.

import { conditionMet } from './haConditions.js';

export { conditionMet };

export const LEVELS = ['normal', 'high', 'urgent'];
export const PLACES = ['bottom', 'top', 'full'];
export const OPS = ['is', 'is_not'];
// How long a rule's takeover stays once it starts: 0 = while the rule is on.
export const DURATIONS = [0, 30, 60, 120, 300, 600];
// Caps on a manifest-declared popover sheet, so one opened unprompted
// can't squat. Time counts only while the sheet is actually on screen:
// waiting behind another sheet, preempted by an urgent one, or hidden
// while the display sleeps burns nothing. One open stretch closes
// itself after POPOVER_MAX_MS visible, and past POPOVER_BUDGET_MS
// visible in any rolling POPOVER_BUDGET_WINDOW_MS a stretch closes
// once it has had POPOVER_MIN_STRETCH_MS. The budget is a soft cap,
// never a reopen gate: a fresh ask always opens and always gets its
// minimum stretch, because the host can't tell a person's tap from a
// plugin's timer and a silent dead button is worse than a squatter
// flickering shut and open once a minute (a ✕ still stops it). The
// caps are deliberately tap-friendly: an auto-close earns no lockout
// at all and the rapid-reopen pause is a breath, not a minute. Only a
// plugin asking on every update — reopening inside
// POPOVER_RAPID_REOPEN_MS of a ✕, or a fifth open inside
// POPOVER_BURST_WINDOW_MS — earns the brief POPOVER_RAPID_GAP_MS pause.
export const POPOVER_MAX_MS = 5 * 60 * 1000;
export const POPOVER_BUDGET_MS = 10 * 60 * 1000;
export const POPOVER_BUDGET_WINDOW_MS = 15 * 60 * 1000;
export const POPOVER_MIN_STRETCH_MS = 60 * 1000;
export const POPOVER_ANTI_FLICKER_MS = 0;
export const POPOVER_RAPID_REOPEN_MS = 2 * 1000;
export const POPOVER_BURST_WINDOW_MS = 15 * 1000;
export const POPOVER_BURST_MAX_OPENS = 4;
export const POPOVER_RAPID_GAP_MS = 2 * 1000;

const ENTITY_ID = /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/;
const WIDGET = /^(calendar|weather|chores|photos|plugin:[^\s/\\]{1,200})$/;

export const levelRank = (level) => Math.max(0, LEVELS.indexOf(level));

export function normalizeTakeover(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !raw.id) return null;
  if (typeof raw.widget !== 'string' || !WIDGET.test(raw.widget)) return null;
  if (typeof raw.entity !== 'string' || !ENTITY_ID.test(raw.entity)) return null;
  if (typeof raw.state !== 'string' || !raw.state) return null;
  const seconds = Number(raw.seconds);
  return {
    id: raw.id,
    widget: raw.widget,
    entity: raw.entity,
    op: OPS.includes(raw.op) ? raw.op : 'is',
    state: raw.state.slice(0, 100),
    level: LEVELS.includes(raw.level) ? raw.level : 'high',
    place: PLACES.includes(raw.place) ? raw.place : 'bottom',
    seconds: Number.isFinite(seconds) ? Math.min(3600, Math.max(0, Math.round(seconds))) : 0,
    enabled: raw.enabled !== false,
  };
}

export function normalizeTakeovers(raw) {
  const seen = new Set();
  return (Array.isArray(raw) ? raw : [])
    .map(normalizeTakeover)
    .filter((rule) => rule && !seen.has(rule.id) && seen.add(rule.id))
    .slice(0, 30);
}

export function newTakeoverId() {
  return `takeover-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}


/**
 * Follow each rule over time: when its condition turns on it starts (and any
 * ✕ from before is forgotten); a rule with a duration ends that long after.
 * `memory` is { [ruleId]: { since, on } }; returns the next memory and the
 * rules showing now: [{ rule, since }].
 * `states` null is Home Assistant away: nothing shows, and nothing is
 * forgotten, so a rule still on when it's back carries on as before (no new
 * start, no second chime, a ✕ still holds).
 */
export function stepRules(rules, states, memory, nowMs) {
  if (states == null) return { memory: memory || {}, live: [] };
  const next = {};
  const live = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const met = conditionMet(rule, states);
    const before = memory?.[rule.id];
    if (!met) continue;
    const since = before?.on ? before.since : nowMs;
    next[rule.id] = { since, on: true };
    if (rule.seconds > 0 && nowMs - since >= rule.seconds * 1000) continue;
    live.push({ rule, since });
  }
  return { memory: next, live };
}

/**
 * A plugin's ask (HomeGlow.attention(level, { size })) on top of what it
 * asked before. `requests` is { [widget]: { level, size, at } }. Asking the
 * same again returns `requests` itself: no new start, so no second chime,
 * and a ✕ on it holds. A new level starts again; a new size alone doesn't.
 * level null drops the ask.
 */
export function withAsk(requests, widget, level, size, nowMs) {
  const was = requests[widget];
  if (level === null) {
    if (!was) return requests;
    const { [widget]: _gone, ...rest } = requests;
    return rest;
  }
  if (was && was.level === level && was.size === size) return requests;
  return { ...requests, [widget]: { level, size, at: was && was.level === level ? was.at : nowMs } };
}

/**
 * Who goes where. `candidates` is [{ key, level, place, since }], already
 * leaving out anything dismissed. Most important first (then the earliest):
 * one wanting the whole screen gets it if it's first; otherwise each takes the
 * half it asked for, or the other half if that's taken; the rest wait.
 * While `pinned`, only urgent ones show. Returns { full, top, bottom } (keys
 * or null) and `waiting` (keys).
 */
export function arrange(candidates, { pinned = false, popoverGap = false } = {}) {
  const sorted = candidates
    .filter((item) => !pinned || item.level === 'urgent')
    .slice()
    .sort((a, b) => levelRank(b.level) - levelRank(a.level) || a.since - b.since);
  const out = { full: null, top: null, bottom: null, anchored: null, waiting: [] };
  // One manifest-declared popover at a time; the rest wait.
  // Rule-backed sheets are never held back by that.
  const list = [];
  let popoverSeen = popoverGap;
  for (const item of sorted) {
    if (item.popover && popoverSeen) { out.waiting.push(item.key); continue; }
    if (item.popover) popoverSeen = true;
    list.push(item);
  }
  if (list.length && list[0].place === 'full') {
    out.full = list[0].key;
    out.waiting = [...list.slice(1).map((item) => item.key), ...out.waiting];
    return out;
  }
  // Sheets first: a rule's sheet (the household asked to be shown it)
  // preempts an anchored popover, which waits and returns after —
  // the two would only overlap. An anchored popover alongside nothing
  // grows in place; it never takes a half.
  for (const item of list) {
    if (item.place === 'anchored') continue;
    const wants = item.place === 'full' ? 'bottom' : item.place;
    const other = wants === 'top' ? 'bottom' : 'top';
    if (!out[wants]) out[wants] = item.key;
    else if (!out[other]) out[other] = item.key;
    else out.waiting.push(item.key);
  }
  for (const item of list) {
    if (item.place !== 'anchored') continue;
    if (!out.top && !out.bottom && !out.anchored) out.anchored = item.key;
    else out.waiting.push(item.key);
  }
  return out;
}

/**
 * Where a plugin's manifest says its popover goes: 'anchored' (grows
 * in place from its grid spot — the default, and what {} means), or a
 * 'bottom'/'top' half-screen sheet. Null when it declares no popover.
 */
export function popoverPlace(manifest) {
  const popover = manifest?.popover;
  if (!popover || typeof popover !== 'object' || Array.isArray(popover)) return null;
  // Unknown keys reject the upload (server/index.js); one that slipped
  // in anyway declares nothing rather than guessing at its meaning.
  if (Object.keys(popover).some((key) => key !== 'place')) return null;
  if (popover.place === undefined || popover.place === 'anchored') return 'anchored';
  return popover.place === 'bottom' || popover.place === 'top' ? popover.place : null;
}

/**
 * A plugin's declared-sheet visible-time ledger: { segments, since },
 * where segments are finished on-screen stretches [startMs, endMs] and
 * since is when the current stretch started (null while off screen).
 * Only visible time counts, so waiting, preemption and display sleep
 * (the hook shifts `since` past a sleep gap) burn no budget.
 */
export function popoverVisibleMs(ledger, nowMs) {
  if (!ledger) return 0;
  const windowStart = nowMs - POPOVER_BUDGET_WINDOW_MS;
  let total = 0;
  for (const [start, end] of ledger.segments || []) {
    total += Math.max(0, Math.min(end, nowMs) - Math.max(start, windowStart));
  }
  if (ledger.since != null) total += Math.max(0, nowMs - Math.max(ledger.since, windowStart));
  return total;
}

/** Visible budget left in the rolling window; <= 0 means spent. */
export const popoverBudgetLeftMs = (ledger, nowMs) =>
  POPOVER_BUDGET_MS - popoverVisibleMs(ledger, nowMs);

/**
 * A declared sheet on screen now has outstayed its caps: this stretch
 * hit POPOVER_MAX_MS, or the rolling visible-time budget is spent and
 * this stretch has had its guaranteed POPOVER_MIN_STRETCH_MS. The
 * minimum is what makes the budget soft: a fresh ask always opens
 * (the hook never gates an ask on the budget), so a person re-tapping
 * after an auto-close gets a usable minute instead of a dead button.
 */
export function popoverVisibleExpired(ledger, nowMs) {
  if (!ledger || ledger.since == null) return false;
  const stretch = nowMs - ledger.since;
  return stretch >= POPOVER_MAX_MS
    || (stretch >= POPOVER_MIN_STRETCH_MS && popoverBudgetLeftMs(ledger, nowMs) <= 0);
}

/** Drop ledger stretches too old to count against the budget. */
export function prunePopoverLedger(ledger, nowMs) {
  if (!ledger) return ledger;
  const windowStart = nowMs - POPOVER_BUDGET_WINDOW_MS;
  const segments = (ledger.segments || []).filter(([, end]) => end > windowStart);
  return segments.length === (ledger.segments || []).length ? ledger : { ...ledger, segments };
}

/**
 * May this plugin open a declared sheet now? `guard` is
 * { dismissedAt, opens, blockedUntil }: when its sheet was last closed
 * with ✕, when its sheets last became visible, and any rapid-reopen
 * pause already earned. A normal re-tap after ✕ is allowed; reopening
 * within POPOVER_RAPID_REOPEN_MS of the ✕, or opening more than
 * POPOVER_BURST_MAX_OPENS times in POPOVER_BURST_WINDOW_MS, is refused
 * and earns a POPOVER_RAPID_GAP_MS pause. Returns { allow, blockedUntil }.
 */
export function popoverOpenGuard(guard, nowMs) {
  const blockedUntil = guard?.blockedUntil || 0;
  if (nowMs < blockedUntil) return { allow: false, blockedUntil };
  const rapid = guard?.dismissedAt != null && nowMs - guard.dismissedAt < POPOVER_RAPID_REOPEN_MS;
  const recentOpens = (guard?.opens || []).filter((at) => nowMs - at < POPOVER_BURST_WINDOW_MS).length;
  if (rapid || recentOpens >= POPOVER_BURST_MAX_OPENS) {
    return { allow: false, blockedUntil: nowMs + POPOVER_RAPID_GAP_MS };
  }
  return { allow: true, blockedUntil: 0 };
}

/**
 * A new declared ask supersedes older declared asks still waiting for
 * the one sheet slot, so a stale tap can't ambush the wall minutes
 * later. The sheet on screen (in `visible`) and rule-backed asks
 * (not in `declaredOnly`) are untouched. Returns `requests` itself
 * when nothing was superseded.
 */
export function withoutWaitingPopovers(requests, keepWidget, visible, declaredOnly) {
  const stale = Object.keys(requests).filter((widget) =>
    widget !== keepWidget && declaredOnly.has(widget) && !visible.has(widget));
  if (stale.length === 0) return requests;
  const next = { ...requests };
  stale.forEach((widget) => { delete next[widget]; });
  return next;
}

/**
 * Where a plugin's ask puts its sheet, and at what level. `source` is
 * { place, popover }: a takeover rule's place, or the half a manifest
 * declaration grants (popover: true). Urgent fills the screen unless it
 * asked to keep to its half; 'normal'/'high' asks open quietly in the
 * source's half (a rule's sheet may take the whole screen with size
 * 'full'; a declared popover is clamped to its half and to 'normal' —
 * loud, full and priority stay with rules, so a declaration-only ask
 * can never outrank a household rule or another sheet by asking
 * 'high').
 */
export function askSheet(ask, source) {
  const place = !source.popover && (ask.size === 'full' || (ask.level === 'urgent' && ask.size !== 'half'))
    ? 'full'
    : ask.size === 'half' && source.place === 'full' ? 'bottom' : source.place;
  return { level: source.popover ? 'normal' : ask.level, place };
}

/**
 * Which source governs a plugin's ask when its rule is NOT live: a
 * quiet ask from a plugin that declares a popover rides the
 * declaration (its place, clamped, capped) even when a takeover rule
 * also names it — the rule exists for the loud moments (urgent,
 * full, chime), and letting it swallow quiet asks would send a
 * tapped-open call log to the rule's half-screen sheet instead of
 * growing in place as declared. Urgent still rides the rule, and a
 * quiet ask with no declaration keeps to the rule's half as before.
 * Returns { place, popover } or null when neither grants anything.
 */
export function askSource(ask, rule, declaredPlace) {
  if (declaredPlace && ask.level !== 'urgent') return { place: declaredPlace, popover: true };
  if (rule) return { place: rule.place, popover: false };
  return null;
}
