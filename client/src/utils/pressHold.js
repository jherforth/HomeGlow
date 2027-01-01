// Press and hold, for a touchscreen that otherwise treats every touch as a
// tap. A press that stays put for `holdMs` is a hold; lifting earlier, or
// sliding more than `slopPx`, is not. The caller feeds pointer events in and
// learns two things: when a hold happens (`onHold`), and whether the release
// that follows is something other than a tap (`up()` returns true), so the
// click the browser sends after it can be ignored instead of acting as one.
//
// Between a tap and a hold is a press let go too early, or one that slid. It
// does nothing: whoever made it was reaching for a hold, and treating it as a
// tap would punish a near miss.

export const HOLD_MS = 450;
export const HOLD_SLOP_PX = 12;
/** A press released within this is a tap. */
export const TAP_MS = 250;

export function createPressHold({
  onHold,
  holdMs = HOLD_MS,
  slopPx = HOLD_SLOP_PX,
  tapMs = TAP_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let timer = null;
  let start = null;
  let held = false;
  let slid = false;
  let downAt = null;

  const cancel = () => {
    if (timer) clearTimer(timer);
    timer = null;
    start = null;
  };

  return {
    /** The pointer landed at x, y on `target` (anything the caller wants back). */
    down(x, y, target) {
      cancel();
      held = false;
      slid = false;
      downAt = now();
      start = { x, y, target };
      timer = setTimer(() => {
        timer = null;
        held = true;
        onHold?.(target, { x, y });
      }, holdMs);
    },
    /** The pointer moved; sliding past the slop turns the press into a drag. */
    move(x, y) {
      if (!start || !timer) return;
      if (Math.hypot(x - start.x, y - start.y) > slopPx) {
        cancel();
        slid = true;
      }
    },
    /** The pointer lifted. True when this release was not a tap. */
    up() {
      const notATap = held || slid || (downAt !== null && now() - downAt > tapMs);
      cancel();
      held = false;
      slid = false;
      downAt = null;
      return notATap;
    },
    /** Lost the pointer (pointercancel, blur): forget the press. */
    cancel() {
      cancel();
      held = false;
      slid = false;
      downAt = null;
    },
  };
}
