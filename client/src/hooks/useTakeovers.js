import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  arrange, askSheet, askSource, levelRank, popoverOpenGuard,
  popoverVisibleExpired, prunePopoverLedger, stepRules, withAsk,
  withoutWaitingPopovers, POPOVER_ANTI_FLICKER_MS,
} from '../utils/takeovers.js';
import { PLUGIN_ATTENTION_EVENT } from '../components/PluginWidgetWrapper.jsx';
import { wakeDisplay } from '../utils/displayDim.js';
import { playSound, soundUrl } from '../utils/choreSound.js';

const TICK_MS = 1000;
// A tick arriving this late means the display slept (or the tab was
// frozen): the gap is not visible time and burns no popover budget.
const SLEEP_GAP_MS = 5000;
const NONE = { candidates: [], byKey: {} };
const CHIME = 'chime.wav';

/**
 * Runs a display's takeovers (utils/takeovers.js): which rules are on, what
 * the plugins showing asked for (HomeGlow.attention), what was closed with ✕,
 * and where each goes. An urgent one wakes the screen and chimes, once.
 *
 * - rules: the display's takeover rules
 * - popovers: { widget: 'anchored'|'bottom'|'top' } for plugins that
 *   declare a manifest popover and are assigned on this display; their
 *   quiet asks open with no rule (urgent still needs one) — anchored
 *   grows in place in the grid, bottom/top is a half-screen sheet
 * - haStates: Home Assistant's states for them, or null while it's away
 * - pinned: a mode is pinned on the wall (only urgent ones show)
 * - enabled: false on a phone or before settings load
 *
 * A plugin may have both a takeover rule and a popover declaration
 * (a phone widget: ringing is urgent through its rule, a tapped call
 * log is a quiet popover). The rule governs loud asks and while its
 * condition is live; a quiet ask rides the declaration — its place,
 * clamped to 'normal', capped by visible time (utils/takeovers.js) —
 * so the rule's half never swallows a tapped-open popover. A quiet
 * ask with no declaration keeps to its rule's half, uncapped.
 *
 * Returns { slots: { full, top, bottom } ({ key, widget, level } or null),
 * anchored (the same shape, for a popover growing in place in the grid —
 * its widget stays in the grid, so it is NOT in showing), showing (a Set
 * of widget names shown as sheets), dismiss(key) }.
 */
export default function useTakeovers({ rules, popovers = {}, haStates, pinned, enabled }) {
  const [now, setNow] = useState(() => Date.now());
  const [requests, setRequests] = useState({}); // widget -> { level, size, at }
  const [dismissed, setDismissed] = useState({}); // key -> { since, rank }
  const memoryRef = useRef({});
  const requestsRef = useRef(requests);
  requestsRef.current = requests;
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const announcedRef = useRef(new Set());
  // Popover cap bookkeeping, in refs so closing a sheet re-renders
  // nothing and never re-binds the attention listener:
  // - ledgerRef: widget -> { segments, since } visible-time ledger
  // - guardRef: widget -> { dismissedAt, opens, blockedUntil }
  // - antiFlickerUntilRef: ms until which no declared sheet opens
  // - visiblePopoversRef: declared widgets on screen right now
  const ledgerRef = useRef({});
  const guardRef = useRef({});
  const antiFlickerUntilRef = useRef(0);
  const visiblePopoversRef = useRef(new Set());

  const listening = enabled && (rules.some((rule) => rule.enabled) || Object.keys(popovers).length > 0);

  // A plugin raising or closing its own takeover.
  useEffect(() => {
    if (!listening) return undefined;
    const onAttention = (event) => {
      const { widget, level, size } = event.detail || {};
      const at = Date.now();
      const ruled = rules.some((rule) => rule.enabled && rule.widget === widget);
      const declared = popovers[widget] !== undefined;
      if (!ruled && !declared) return;
      if (level === null) {
        // Closing is the plugin's ✕: hide what's showing for it now. A
        // declared popover just forgets its ask, so asking again
        // reopens it (subject to the caps below) — even when a rule
        // also names the plugin, as long as the ask being closed was
        // the quiet declared one.
        const prior = requestsRef.current[widget];
        const wasDeclared = declared && prior && prior.level !== 'urgent';
        setRequests((prev) => withAsk(prev, widget, null, size, at));
        if (ruled && !wasDeclared) {
          setDismissed((prev) => {
            const next = { ...prev };
            rules.filter((rule) => rule.widget === widget).forEach((rule) => {
              const since = memoryRef.current[rule.id]?.since ?? 0;
              next[rule.id] = { since, rank: levelRank('urgent') };
            });
            next[`ask:${widget}`] = { since: 0, rank: levelRank('urgent') };
            return next;
          });
        }
        return;
      }
      // A declaration grants a quiet sheet only; loud/full needs a rule.
      if (!ruled && level === 'urgent') return;
      // The same ask again (a plugin asking on every update) changes
      // nothing: no new start, no second chime, a ✕ on it stays closed,
      // and it trips none of the popover guards below.
      if (withAsk(requestsRef.current, widget, level, size, at) === requestsRef.current) return;
      if (declared && level !== 'urgent') {
        // While a mode is pinned a declared ask is dropped, not queued
        // to pop open when the pin comes off. (Rule-backed quiet asks
        // are kept; arrange() hides them while pinned.)
        if (pinnedRef.current) return;
        // Anti-flicker gap after another sheet's auto-close and the
        // rapid-reopen guard after this plugin's ✕. The visible-time
        // budget never gates a fresh ask — it only closes a stretch
        // that has had its minimum (utils/takeovers.js) — so a tap
        // after an auto-close always opens something. None of these
        // ever touch a rule.
        if (at < antiFlickerUntilRef.current) return;
        const guard = popoverOpenGuard(guardRef.current[widget], at);
        if (!guard.allow) {
          guardRef.current[widget] = { ...guardRef.current[widget], blockedUntil: guard.blockedUntil };
          return;
        }
        // The newest declared ask supersedes older ones still waiting
        // for the one slot, so a stale tap can't ambush the wall later.
        const declaredOnly = new Set(Object.keys(popovers));
        setRequests((prev) => withAsk(
          withoutWaitingPopovers(prev, widget, visiblePopoversRef.current, declaredOnly),
          widget, level, size, at));
        return;
      }
      setRequests((prev) => withAsk(prev, widget, level, size, at));
    };
    window.addEventListener(PLUGIN_ATTENTION_EVENT, onAttention);
    return () => window.removeEventListener(PLUGIN_ATTENTION_EVENT, onAttention);
  }, [listening, rules, popovers]);

  // The once-a-second tick re-checks the rules, but the answer is kept as
  // it was unless something changed, so the dashboard (which rebuilds its
  // widgets when what's showing changes) is left alone between changes.
  const lastRef = useRef(NONE);
  const { candidates, byKey } = useMemo(() => {
    if (!enabled) { lastRef.current = NONE; return NONE; }
    // The tick stops while idle, so `now` may be stale when a rule or
    // ask wakes this up; never reason from a clock behind the wall.
    const at = Math.max(now, Date.now());
    const step = stepRules(rules, haStates, memoryRef.current, at);
    memoryRef.current = step.memory;
    const list = [];
    const seenWidget = new Set();
    const keyed = {};
    const add = (key, widget, level, place, since, popover = false) => {
      if (seenWidget.has(widget)) return;
      const hidden = dismissed[key];
      if (hidden && hidden.since === since && levelRank(level) <= hidden.rank) return;
      seenWidget.add(widget);
      const item = { key, widget, level, place, since, popover };
      list.push(item);
      keyed[key] = item;
    };
    // The plugin's ask, layered on its rule (askSheet: urgent fills the
    // screen unless it asked to keep to its half; quieter asks keep to
    // the rule's half). A live rule always wins over a declaration.
    const askOn = (rule) => {
      const ask = requests[rule.widget];
      return ask ? askSheet(ask, rule) : { level: rule.level, place: rule.place };
    };
    const live = step.live.slice().sort((a, b) => levelRank(askOn(b.rule).level) - levelRank(askOn(a.rule).level));
    const liveRuleWidgets = new Set(live.map(({ rule }) => rule.widget));
    for (const { rule, since } of live) {
      const { level, place } = askOn(rule);
      add(rule.id, rule.widget, level, place, since);
    }
    // An ask from a plugin whose rule isn't on opens its sheet too: urgent
    // through a rule (the food hit its target on the Patio tab) fills the
    // screen, wakes and chimes; a quiet ask that declares a popover (a
    // call log tapped open) grows in place / shows in its declared half
    // at 'normal', capped (one at a time, visible-time budget —
    // utils/takeovers.js), even when a rule also names the plugin; a
    // quiet ask with a rule but no declaration keeps to the rule's half
    // (the whole screen with size 'full') as before.
    for (const [widget, ask] of Object.entries(requests)) {
      if (seenWidget.has(widget) || liveRuleWidgets.has(widget)) continue;
      const rule = rules.find((item) => item.enabled && item.widget === widget);
      // askSource: a quiet declared ask rides its declaration even
      // when a rule also names the plugin; urgent rides the rule.
      const source = askSource(ask, rule, popovers[widget]);
      if (!source) continue;
      const { level, place } = askSheet(ask, source);
      add(`ask:${widget}`, widget, level, place, ask.at, source.popover);
    }
    const next = { candidates: list, byKey: keyed };
    if (JSON.stringify(next) === JSON.stringify(lastRef.current)) return lastRef.current;
    lastRef.current = next;
    return next;
  }, [enabled, rules, popovers, haStates, now, requests, dismissed]);

  const popoverGap = now < antiFlickerUntilRef.current;
  const placed = useMemo(
    () => arrange(candidates, { pinned, popoverGap }),
    [candidates, pinned, popoverGap]);

  const slots = useMemo(() => {
    const pick = (key) => (key ? byKey[key] || null : null);
    return { full: pick(placed.full), top: pick(placed.top), bottom: pick(placed.bottom) };
  }, [placed, byKey]);
  const anchored = placed.anchored ? byKey[placed.anchored] || null : null;

  // Tick only while something is live or requested: an idle display
  // with popover plugins merely assigned does not re-render every
  // second. A late tick means the display slept; shift open ledgers
  // past the gap so sleep burns no visible-time budget.
  const ticking = enabled && (Object.keys(requests).length > 0 || candidates.length > 0);
  useEffect(() => {
    if (!ticking) return undefined;
    let lastTick = Date.now();
    const timer = setInterval(() => {
      const at = Date.now();
      const gap = at - lastTick;
      lastTick = at;
      if (gap > SLEEP_GAP_MS) {
        for (const ledger of Object.values(ledgerRef.current)) {
          if (ledger.since != null) ledger.since += gap - TICK_MS;
        }
      }
      setNow(at);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);

  // Urgent: wake the screen and chime, once each time it becomes urgent.
  useEffect(() => {
    for (const item of [slots.full, slots.top, slots.bottom]) {
      if (!item || item.level !== 'urgent') continue;
      const id = `${item.key}:${item.since}`;
      if (announcedRef.current.has(id)) continue;
      announcedRef.current.add(id);
      wakeDisplay();
      playSound(soundUrl(CHIME), 0.7);
    }
  }, [slots]);

  // Bookkeeping each pass: sync visible-time ledgers with what's on
  // screen, auto-close a declared sheet that outstayed its caps, and
  // forget requests/dismissals that outlive their reason. Rule-backed
  // quiet asks are never forgotten here while their rule exists —
  // pinned or not — and a ✕-dismissed rule ask is kept until the
  // plugin lowers or closes it, so re-asking the same thing never
  // fights the ✕. A declared sheet's ✕ clears its ask outright (see
  // dismiss), so a later tap reopens it.
  useEffect(() => {
    const at = Date.now();
    const visiblePopovers = new Set(
      [slots.full, slots.top, slots.bottom, anchored].filter((item) => item?.popover).map((item) => item.widget));
    visiblePopoversRef.current = visiblePopovers;
    for (const [widget, ledger] of Object.entries(ledgerRef.current)) {
      if (ledger.since != null && !visiblePopovers.has(widget)) {
        ledger.segments = [...(ledger.segments || []), [ledger.since, at]];
        ledger.since = null;
      }
      ledgerRef.current[widget] = prunePopoverLedger(ledger, at);
    }
    for (const widget of visiblePopovers) {
      const ledger = ledgerRef.current[widget] || { segments: [], since: null };
      if (ledger.since == null) {
        ledger.since = at;
        // Count a fresh ask becoming visible as an open for the burst
        // guard; the same ask returning from preemption is not one.
        const guard = guardRef.current[widget] || {};
        if (requests[widget] && guard.lastAskAt !== requests[widget].at) {
          guard.lastAskAt = requests[widget].at;
          guard.opens = [...(guard.opens || []).filter((open) => at - open < 60 * 1000), at];
        }
        guardRef.current[widget] = guard;
      }
      ledgerRef.current[widget] = ledger;
    }
    // Auto-close: forget the ask and start the brief anti-flicker gap.
    // Re-asking reopens it (with its minimum stretch); the gap only
    // keeps another sheet from flickering straight into its place.
    const expired = [...visiblePopovers].filter(
      (widget) => popoverVisibleExpired(ledgerRef.current[widget], at));
    if (expired.length) {
      antiFlickerUntilRef.current = at + POPOVER_ANTI_FLICKER_MS;
      for (const widget of expired) {
        const ledger = ledgerRef.current[widget];
        ledger.segments = [...(ledger.segments || []), [ledger.since, at]];
        ledger.since = null;
      }
    }
    setRequests((prev) => {
      const liveWidgets = new Set(candidates.map((item) => item.widget));
      const stale = Object.keys(prev).filter((widget) => {
        if (expired.includes(widget)) return true;
        if (prev[widget].level === 'urgent') return false;
        if (liveWidgets.has(widget)) return false;
        const hidden = dismissed[`ask:${widget}`];
        return !(hidden && hidden.since === prev[widget].at);
      });
      if (stale.length === 0) return prev;
      const next = { ...prev };
      stale.forEach((widget) => { delete next[widget]; });
      return next;
    });
    // A dismissal is kept only while what it hides still exists: the
    // ask it closed, or a rule still on. Anything else is forgotten,
    // so entries can't leak for plugins long gone.
    setDismissed((prev) => {
      const kept = Object.entries(prev).filter(([key, hidden]) => {
        if (key.startsWith('ask:')) {
          const ask = requests[key.slice(4)];
          return ask && hidden.since === ask.at;
        }
        return memoryRef.current[key]?.on === true;
      });
      if (kept.length === Object.keys(prev).length) return prev;
      return Object.fromEntries(kept);
    });
  }, [candidates, dismissed, requests, slots, anchored, now]);

  const dismiss = useCallback((key) => {
    const item = byKey[key];
    if (!item) return;
    if (item.popover) {
      // Clear the ask so a later tap reopens the sheet; the rapid-
      // reopen guard (not a blanket lockout) stops a nag loop.
      guardRef.current[item.widget] = {
        ...guardRef.current[item.widget], dismissedAt: Date.now(),
      };
      setRequests((prev) => {
        if (!prev[item.widget]) return prev;
        const next = { ...prev };
        delete next[item.widget];
        return next;
      });
      return;
    }
    // The plugin's ask is kept, so asking the same again stays closed; a
    // new ask (after attention(null), or a higher level) shows again.
    setDismissed((prev) => ({ ...prev, [key]: { since: item.since, rank: levelRank(item.level) } }));
  }, [byKey]);

  const showing = useMemo(
    () => new Set([slots.full, slots.top, slots.bottom].filter(Boolean).map((item) => item.widget)),
    [slots]
  );

  return { slots, anchored, showing, dismiss };
}
