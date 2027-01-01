# Features & Domains

This page explains HomeGlow's user-facing feature areas and how each maps onto the
code, so you know where to look when working on a given domain.

## Dashboard, tabs & layout

- Each **device** (browser) has its own set of **tabs** and, per tab, a widget
  **layout** (which widgets, and their x/y/w/h in a 12-column grid).
- Layout editing is toggled by the **lock** control in the `TabBar`. Unlocked, you
  can drag widgets and resize them with edge +/- buttons.
- Layout is persisted to the backend via the `widget-assignments/layout` endpoints,
  which store it inside `tabs.config_json` (see [Database](../architecture/database.md)).
- **Tab order** is managed in Admin → Dashboard → Tabs: up/down arrows (the only
  control that works on touch, since HTML5 drag events never fire there) plus
  row dragging on desktop. Home is fixed at position 1. Both paths post the
  full desired order to `PATCH /api/devices/:deviceName/tabs/reorder`.
- **Copy a device**: `POST /api/devices/:deviceName/copy-from/:sourceDeviceName`
  duplicates tabs + settings — handy for provisioning a new display like an existing one.

**Code:** `WidgetContainer.jsx`, `TabBar.jsx`,
`TabIconModal.jsx`, and the `widgets` memo in `app.jsx`.

## Theming (light / dark / auto)

- Three modes: **light**, **dark**, and **auto** (follows local sunrise/sunset,
  computed from a configured location — no API key or weather provider needed).
- Implemented with CSS variables in `index.css` and a `data-theme` attribute on
  `<html>`. Gradients and interface colors are configurable in the Admin Panel and
  pushed to CSS variables at runtime.
- Preferences persist in `localStorage` (`theme`, `themeMode`, `interfaceColors`).
- **Weather scenes** (issue #247): a theme can list a scene per weather
  condition (manifest version 4, `weather`). The display shows the scene for
  the weather at the appearance location (the one Auto mode uses), checked
  every 10 minutes through `GET /api/weather/condition`, which answers from
  any fresh reading of the place, so it costs no extra provider calls. Night
  is each scene's dark look, so on Auto it follows sunset. A missing scene
  falls back to a related one, then the theme's default. Admin → Look →
  Appearance shows what the theme would show now and can preview each scene
  on the display for 10 minutes. The Weather theme itself ships from
  HomeGlowThemes.

**Code:** theme logic in `app.jsx`, colors in `index.css`,
`ColorPickerPopover.jsx`, `colorContrast.js`; weather scenes in
`utils/weatherScenes.js`, `utils/useWeatherCondition.js`, `resolveTheme` in
`utils/themes.js`, and `getCondition` in `server/services/weather/index.js`.

## Chores & the points system

The chore system uses a **three-table model** (see [Database](../architecture/database.md)):
`chores` (definitions) → `chore_schedules` (recurrence + assignment) →
`chore_history` (completion/points ledger).

- **Recurrence** is expressed as cron (`crontab`). A `NULL` crontab means a
  one-time instance.
- **Every few weeks on set days** (issue #401): "every other Sunday" for the
  cleaners who come fortnightly. Cron can't say it (it has no week number), so
  the rhythm sits beside the crontab: `week_interval` (2, 3 or 4; NULL is every
  week) and `week_anchor` (the Sunday of a week that counts). A day counts when
  the crontab fires and its week is a whole number of intervals from the
  anchor's week. Only for days of the week (day of month and month `*`), on a
  `day-of` or `until-completed` schedule: "stays until done" keeps its
  Sundays however late it's ticked. In an off week the chore isn't due at
  all: no card, no hold on the daily bonus, no miss, "off" in the 7-day row.
  Set it in the wizard's *On certain days of the week* (Every … weeks,
  starting this week or a later one) or a group's **Change days**; the
  board names it "Every other week: Sunday (next Dec 13)". Changing a
  schedule's days keeps it; moving it to another kind of timing drops it, and
  so does the server when an editor that doesn't know about it moves it
  off days of the week. Code: `server/utils/weekRhythm.js`,
  `scheduleFiresOnDate` in `server/utils/cronDay.js` (every "is it due"
  check), and `scheduleFiresOn` in `client/src/utils/choreDays.js`.
- **Duration** controls persistence:
  - `day-of` — shows only on the scheduled day.
  - `until-completed` — a "sticky" chore that stays until done.
  - `once-completed` — sticky, and recurs again after an `interval` (e.g. `3m`).
  - `any-day` — **once in a period, any day of it** (practise an instrument
    once a week; change the furnace filter once every 3 months). The period is
    the schedule's `interval`:
    - `1w`: Sunday to Saturday.
    - `2w`: counted from the week the schedule was made (the household's date,
      not UTC's: one made at 8 pm on a Saturday in Pacific time starts that week).
    - `1m`: a calendar month.
    - `3m`, `6m`: quarters and halves of the year.
    - `1y`: a calendar year.

    Its card shows from the start of the period, and doing it once, any day,
    counts. The card is due on the period's last day. Until then it doesn't hold
    back the daily bonus and no miss is logged. On that last day it counts
    toward the bonus if it's still open, and an undone period is logged as
    **one** miss. A card made on its last day (the chore was added then) doesn't
    count that day, as a follow-up doesn't on the day it arrives. When the next
    period starts, a fresh card replaces the old one, done or not. Moved to
    another kind of timing, or deleted, its open card goes with it, rather than
    staying on as a one-time chore due every day. Its due-time sound rings on
    the card's due date only. Its crontab means nothing (kept at `0 0 * * *`). Set it
    from the board's Add (the wizard's *Once in a while, any day*, or the
    picker's *Once a week, any day*) or the schedule dialog's Duration.
    `weekly`, its name for a day (#362), still works and means every `1w`;
    migration `schema38-anyDayChores` converted those rows. Code:
    `server/services/anyDayChores.js`.
- **Sticky chores** are materialized nightly: the background job creates one-time
  child schedules (`parent_schedule_id`) when a recurring sticky schedule fires.
  When a card is cleared, its history moves to the schedule it came from, so the
  board calendar and the card's 7-day row still find it by chore. Before, those
  rows lost their chore when the card was deleted.
- **Made one-time**: a repeating schedule turned one-time keeps its history,
  but only what's done after the change makes it done.
  `one_time_after_history_id` (migration `schema40-oneTimeAfter`) is the last
  history id at the change; the nightly cleanup counts completions after it.
  Before, a schedule done once while it repeated was cleared undone the night
  after it was made one-time, and its chore with it.
- **What points are called** is the household's choice (issue #392). *Family → Chores →
  Settings → Rewards* sets a name and an emoji, stored as the `POINTS_NAME` and
  `POINTS_ICON` settings. Blank means the default, **Stars** and ⭐, with the name
  translated (*Estrellas*); a chosen name is shown as written in every language. Every
  display follows a change at its next settings poll. Before #392 they were always
  "clams" and 🥟; a household that liked them can type *Clams* and pick 🥟. Code,
  routes, columns and plugin events still say clam (`clam_value`,
  `/api/users/:id/clams`, `clam.deposited`).
- **Points** are a reward currency earned by completing chores; balances are derived
  by summing `chore_history` (no denormalized total). Completing *all* of a user's
  daily chores awards a bonus. **Bonus chores** carry a custom points value of at
  least 1 (a chore worth nothing can't be unassigned, and a chore in the pool can't
  drop to 0); one
  claimed from the pool resets to unassigned each night, done or not, while a card
  from someone's own schedule stays theirs overnight, points or not. Only one
  uncompleted bonus chore per user at a time, enforced where the claim is made.
  Claiming is its own route (`POST /api/chore-schedules/:id/claim`): it records
  the claim date on the schedule (`pool_claimed_on`, migration
  `schema42-poolClaimedOn`), and the nightly cleanup returns only schedules
  carrying that marker — an admin assigning the same chore sets no marker, and
  a transfer to another kid keeps it. A bonus chore can be **offered to some
  people only** (issue #403): the chore dialog's *Who can take this* list
  (`chores.claim_user_ids`, migration `schema44-choreClaimUsers`), shown once
  the chore is worth points, names who may take it, and none picked is
  everyone. The list is the chore's, so every schedule of it and a sticky
  chore's card follow it, however it was scheduled. The dashboard shows a
  claim button only for those people and leaves everyone else out of the
  Transfer dialog; the server refuses both for anyone else
  (`CHORE_NOT_OFFERED`, which the widget shows as a translated message). An
  admin assigning the chore by hand is not held to the list. Deleting a person
  takes them off every list; a list that empties is offered to **nobody**, and
  the chore dialog says so, until someone is picked again.
- **Chore icons** (issue #141): a chore can carry an optional emoji, picked from
  a grouped bank when creating or editing it. On the dashboard the icon **takes
  the place of the checkmark** while the chore is pending, and reverts to the
  usual undo arrow once done — so it costs no horizontal space in a per-user
  column that is only 180–250px wide. Chores without an icon keep the checkmark.
  The icon belongs to the chore, so every schedule of it shows the same picture.
- **All-chores-done celebration** (issue #140): when a user finishes their last
  regular chore, **confetti pops up from the bottom of the screen** and a chime
  plays — the same popcorn physics as the vacation screensaver. Deliberately
  wordless and names nobody: the panel turning green and the clam total already
  say who and what. It draws no backdrop and never intercepts a tap, so the
  dashboard stays usable while it plays. Distinct from the prize celebration,
  which is a centred card with falling confetti.
  - **Two triggers, deduplicated.** The display that completed the chore reacts
    to its own local state, so it needs nothing from the network beyond the
    completion request that just succeeded. The `chore.allCompleted` SSE event
    is what lets *other* displays in the house join in. It originally relied on
    the event alone, which made the whole feature hostage to the event stream
    surviving a deployment's reverse proxy — everything else shown on completion
    is computed locally, so a blocked stream made the celebration the one thing
    that silently did nothing.
  - Fires once per user per day, from whichever route emptied the list —
    completing, receiving a transfer, or snoozing the last chore out of today.
    Undoing the last chore revokes the daily bonus, so redoing it celebrates again.
  - Toggle in **Admin Panel → Family → Chores → Settings** (on by default); it is a
    display preference, so the event still reaches plugins when it is off.
  - Skipped entirely under `prefers-reduced-motion` — the effect is nothing but
    motion, so there is no meaningful reduced version.
- **The prize store** (spending mechanism): `prizes` is the definitions ledger
  in Prize Management; parents stock the store with offers (`prize_offers`).
  Kids browse the 🛍️ Prize Store on the dashboard and **request** an offer;
  a parent **approves or declines** right there (PIN-gated when a PIN is set).
  Approval deducts the cost as a named `spent` ledger row, consumes the offer
  (the definition stays in management), and fires a **full-screen confetti
  celebration + chime** on every display via the `prize.redeemed` event.
  - **Pausing a prize** (⏸ on its row) hides it from the kids' store and refuses
    new requests, without taking it off the shelf. A request already made still
    waits for a parent. The search on Prize Management filters the prize list; the
    store list below it always shows everything.
  - **Repeatable prizes** (a toggle on the definition, shown as 🔁): approval
    returns the offer to the shelf instead of consuming it, for prizes like
    "movie night" that can be redeemed again and again.
  - **Cost splitting**: kids sharing a prize pick "👥 Split cost" and select
    who's in; each participant pays an even `floor(cost / N)` share (the odd
    remainder is silently discounted) and the celebration names everyone.
- **Avatar quick-spend**: tapping a kid's profile picture opens "Redeem Stars" —
  a parent records off-store spending (e.g. a toy bought while out) with an
  optional note that lands in the ledger and metrics.

**Code:** `ChoreWidget.jsx`, `ChoreSchedulesTab.jsx`, `ChoreHistoryTab.jsx`,
`utils/choreHelpers.js`; backend chore routes + `dailyBackgroundProcessing()` in
`server/index.js`.

### Schedules by person

Admin → Family → Chores shows a person's schedules when their **chip** is picked
(**All** is the full list, and each display remembers which it last used).
Unassigned bonus chores have a chip of their own. A person's view shows:

- **A week calendar**, Sunday to Saturday with dates, listing the chores that
  land on each day (hidden schedules left out). Past days read the person's
  chore history: ✓ done (a stays-until-done chore done on a later day shows
  there, marked late), ✗ missed or not done, ⏳ a stays-until-done chore still
  waiting (also shown on today, "from Mon", until it's done); vacation days are striped and marked 🏖️, and days before a schedule
  existed show nothing. An "again after done" chore sits on its next date (the
  server rewrites its crontab to that date when it's done). An any-day chore
  sits on the day it was done. If it isn't done, it's on today (⏳) while its
  card is up, and on its period's last day if that falls in the week shown: ✗
  for a logged miss (or, for a week, not done), planned for one ahead. A
  longer period done in an earlier week shows nothing. Arrows step to other
  weeks. Chores with no fixed day (one-time with no date) are listed under it.
- **The person's chores grouped by schedule**: "Every day", "Weekdays",
  "Mon · Wed · Fri", "Every other day", "Monthly · day 1",
  "Every 3 months · Jan 15, Apr 15, Jul 15, Oct 15", "Every year · Mar 20",
  "One-time · Nov 3", "Again 3 days after done", "Once a month, any day".
  **Add** has two ways in, a **Picker** and a **Wizard**, switched beside the
  dialog's title, and each display remembers which it last used (the picker
  at first). Below either one, the person's own schedules are listed, so a
  chore can join one of those instead (in the wizard, on its first step).
  - **The wizard** steps through it:
    1. How often: certain days of the week, once in a while any day, every
       few days, a date each month, again a while after it's done, or just
       once.
    2. The details for that choice: the days, the period (a week, two weeks,
       a month, three or six months, a year), the number of days, the dates
       of the month, how long after, or the date.
    3. For timings that fall on days only, if it isn't done that day: it goes
       away at the end of the day, or it stays until it's done.
    4. The chores.
    5. A one-line summary, then Add.

    Back keeps the answers given. `components/ScheduleWizard.jsx`.
  - **The picker** offers the common timings,
    **Monthly** (pick the
  day of the month), **Custom** (every 1, 3, 6 or 9 months or a year, on set
  dates from a start date or counted from when it's done; 9 months only counts
  from when it's done), or any set of days; then a tick list of
  chores, with **New chore** right there. A group can change its days (with a
  count of the chores it changes), be copied to other people (chores they
  already have stay put), or be removed. A chore is dragged (mouse or finger)
  between groups. A row shows a "Stays until done" tag when that is set (in the
  chore's settings, Day Of ↔ Until Completed). The Add menu lists every common
  schedule, even ones the person already has (picking one adds to it); its day
  row and Change days start on Sunday, and Change days has Every day, Weekdays
  and Weekends quick buttons. The picker's pieces live in
  `components/SchedulePicker.jsx`, shared with the Schedule flow below.

A group is **not stored**: it is the person's schedules whose crontab day
fields match (`utils/choreScheduleGroups.js`). Each chore keeps its own schedule
row, so history, routines, follow-ups and per-chore settings (due time, sound,
expiry, sticky, snooze) work as before, and are set with each chore's settings
button. Moving a chore or changing a group's days rewrites only the day fields
of each schedule; its time of day is kept. A chore sits in one group per person:
adding it to another moves its schedule there. Sticky chores' daily copies
(`parent_schedule_id`) are left out of the view.

**Code:** `ChoreScheduleBoard.jsx`, `utils/choreScheduleGroups.js`.

**Schedule a new chore** (`components/ScheduleChoreDialog.jsx`). The New chore
dialog has **Cancel**, **Create** and **Schedule**. Schedule saves the chore
and steps through giving it schedules:
1. Who it's for: tap to pick one or more people, or **Bonus chores** (no one
   in particular), then **Next**. Everyone picked gets the same schedule (one
   schedule row each); an info line says so.
2. When: the same Picker | Wizard as the board's Add. With one person picked,
   their own schedules are listed below to join one instead.
3. A one-line summary, with **Complete**. Under it, an info box offers **Next
   schedule**: that saves this round and goes back to step 1, for someone
   else with a different schedule.

Each round is saved as it's confirmed. **Cancel** drops only the one in
progress; the chore, and any schedules already saved, stay. People already
scheduled in the flow are marked and can't be picked again. Editing a chore,
or making one from the board's Add (already scheduling it), shows no Schedule
button.

### Chore due-time sounds

A schedule can carry a **due time** (`HH:MM`) and play a **notification sound** on
the display when that time arrives. Configured per chore in the schedule editor
(due-time picker, "play sound when due" toggle, a previewable sound picker, and an
optional follow-up **reminder interval** that repeats until the chore is completed).

- **Sound bank:** short, self-authored WAV tones ship as defaults and are seeded into
  `uploads/sounds/`; users can **upload their own** sounds (`.mp3/.wav/.ogg/...`) via
  the picker. Managed through `/api/sounds*` and served from `/Uploads/sounds/`.
- **Layered gating** — all three must be on for a chore to ring:
  1. **Global master** (`CHORE_SOUND_ENABLED`) in Admin → Family → Chores → Settings + a default sound and volume.
  2. **Per-device mute** — the 🔔/🔕 button on the chore widget (stored in
     `choreWidgetSettings.soundEnabled` in device settings) silences one display.

- **Per-device user visibility** (`choreWidgetSettings.hiddenUserIds`): the gear on
  the chore widget hides users on that display only. Ordering stays global
  (`users.sort_order`). Stores who is *hidden*, so a user added later shows up
  everywhere by default. Hiding everyone shows an explanatory panel rather than an
  empty widget.
  3. **Per-schedule** `sound_enabled` + `due_time`.
- **The ringer** runs app-level (`useChoreSoundScheduler`), so it fires regardless of
  which tab is showing. It rings once at the due time if the chore is still incomplete
  (repeating at the reminder interval until done, or until it expires), primes already-past due times on
  load so it doesn't blast missed alerts, and de-dupes via `localStorage`. Browser
  autoplay is unlocked on the first user interaction.

**Code:** `hooks/useChoreSoundScheduler.js`, `utils/choreSound.js`,
`components/SoundPicker.jsx`; the sound fields on `chore_schedules`; `/api/sounds*` +
seeding in `server/index.js`; defaults generated by `server/scripts/generateDefaultSounds.js`.

### Chores that expire (issue #279)

A schedule with a due time can also **expire**: *Expires* in the schedule editor picks
*Never*, *At the due time*, or 15 minutes to 12 hours after it (`expire_minutes`). It
needs a due time, and clearing the due time clears it. A one-time chore with a due date
expires on that date; any other on the day it is shown for. The buffer can run past
midnight.

- **Once expired and not done,** the card turns red, the due-time chip reads *Expired*
  and the tick button becomes a red ✕. The day can't be finished, so its daily bonus is
  out of reach. Its chime stops too: reminders end with the expiry.
- **Tapping it** asks the child to go get a parent. *No* closes it and changes nothing.
  *Yes* asks for the admin PIN (unless none is set or the device remembers it), then
  completes the chore for its full clams. It counts toward the day, and the history row
  is marked `approved_late` (*Approved late* in Admin History).
- **The server enforces it:** `POST /api/chores/complete` answers 403 `CHORE_EXPIRED`
  for an expired chore unless the body says `parent_approved: true`, so another screen
  or a plugin can't complete one without a parent.
- **Routines** expire their buffer after the routine's **end time**, set in the routine
  editor (a weekday routine also needs its start time). Steps still to do show a red ✕;
  one parent's yes completes the whole routine.

**Code:** `server/utils/choreExpiry.js` and `client/src/utils/choreExpiry.js` (the same
rule, kept in step); `completeChoreSchedule()` in `server/index.js`;
`components/LateApprovalDialog.jsx`, `components/ExpiresSelect.jsx`; migration
`schema32-choreExpiry`.

### Chore due-dates (issue #97)

A schedule can carry a **calendar due date** (`due_date`, `YYYY-MM-DD`) — a deadline,
distinct from the due-*time* chime above. It's aimed at **one-off chores** (which already
persist on the list until completed), e.g. "prep the guest sheets by Friday." The chore row
colors by urgency: **yellow** when due today, **red** (with an "⚠️ Overdue" chip) once past
due, and a plain "Due &lt;date&gt;" chip while upcoming. Completing the chore clears the
coloring. Purely visual — `due_date` does not change which chores appear.

**Code:** `getDueDateStatus`/`formatDueDate` in `utils/choreHelpers.js`; row coloring + chip
in `ChoreWidget.jsx`; the `due_date` field in `ChoreSchedulesTab.jsx`; `due_date` column and
validation in `server/index.js`.

### Reassigning a chore (from the dashboard)

Each chore row has a **swap-arrow** button (when more than one user exists) that opens a
dropdown to move the chore to another person without opening settings. The backend
reassignment (a `PATCH` of the schedule's `user_id`) re-checks the daily "all regular chores
done" bonus for **both** the previous and new owner and never removes points.

**Code:** reassign UI in `ChoreWidget.jsx`; `PATCH /api/chore-schedules/:id` +
`awardDailyRegularBonusIfDue` in `server/index.js`.

### Follow-up chores (issue #241)

Some chores can only start once another is finished: the dishwasher has run, so
*Unload the dishwasher*. A chore can have **up to 3 follow-ups**, set in its edit dialog
under **When it's done**: *"Then give **Unload the dishwasher** to **Liam**, **after 2
hours**."*

- **Trigger:** completing the chore **today**, from any schedule, by anyone, including
  a routine's last step. Each person named gets an ordinary one-time schedule of the
  follow-up chore. Back-dated completions in the Admin Panel don't hand work on.
- **Delay:** right away, or after N minutes or hours (up to 7 days). A delay is a snooze,
  so the follow-up stays hidden, and out of the bonus, until it ends. Follow-ups have no
  due date or time.
- **Fairness:** a follow-up doesn't count toward the daily bonus, or get logged as
  missed, on the day it appeared, since it can arrive at 9 pm. From the next day it
  counts like any one-time chore, and it stays until it's done.
- **No stacking:** while a person still has an open follow-up from a rule, finishing the
  chore again doesn't give them a second one.
- **Undo:** unticking the trigger removes the follow-ups it handed out that nobody has
  done. Ones already done are kept.
- **Chains** (A, then B, then C) work. Loops are refused when saving.
- **Deleting** either chore removes the rule. Follow-ups already handed out stay until
  done.
- **Display:**
  - the widget shows "↪ after Run the dishwasher" on a follow-up;
  - the definitions table shows a chip per follow-up;
  - the schedules table marks follow-up schedules.

**Code:** `chore_followups` table and `chore_schedules.followup_rule_id`,
`triggered_by_schedule_id` and `triggered_on` (migration `schema27-choreFollowups`).
`createFollowupsForCompletion`, `removeOpenFollowupsFrom` and the first-day rule in
`getTodaysRegularChoresForUser` are in `server/index.js`. The dialog is in
`ChoreSchedulesTab.jsx`, and `countsTowardDailyBonus` (`utils/choreHelpers.js`) keeps the
widget in step with the server.

### Routines

A routine is a checklist of steps a child ticks off: brush teeth, make bed, get dressed.
It runs on chosen weekdays, or on the days of matching calendar events ("Get ready for
soccer" on practice and game days). Routines used to be a plugin; they're built in now,
and set up in **Admin → Family → Chores**. That page has five tabs: Chores, Routines,
Schedules, History and Settings. A header that stays in view holds the tabs and the
search. Chips under them pick whose rows show on every tab but Settings: **All**, a
person (the chores scheduled for them, their routines, their week, their record), or
**Bonus** (chores with no one assigned; on History, any chore that paid clams). *Manage steps* on the Routines tab opens the
steps. An old link to Family → Routines lands on that tab.

**Search** filters each tab's rows, and the tabs that know say how many are left
(*Routines (2)*).
A routine also matches on its steps and names the one that did (*Step: Brush Teeth*).
Rows are filtered, not what's in them: the routine editor still shows every step.

- **Each routine is one ordinary chore** (worth 0 clams), with its schedules. It counts
  toward the day once, takes part in the daily bonus, is logged as missed, pauses for
  vacation and appears in the chore history like any chore. The routine owns the chore:
  it's listed under Routines rather than with the chore definitions, and deleting the
  routine deletes it (the history stays).
- **In the schedule views:** a weekday routine sits in its timing group in *By person*,
  and in *All schedules*, marked *Routine · n steps*. A calendar routine is listed once,
  under *On calendar events* (its one-date schedules aren't shown). A routine's row has
  no drag handle, show/hide switch or remove. Its settings open the routine editor, and a
  group's Change days, Copy to and Remove leave its routines alone. The server refuses
  changes made around the routine: renaming its chore, adding a schedule to it, or
  changing the schedule's days, time or person (409). Snoozing, hiding and deleting still
  work.
- **For several people at once:** a new routine can be for several people; each gets
  their own copy, with their own ticks and streak. A routine's **Copy** button makes one
  for someone else later: the editor opens filled in from it, for no one yet. Routines can
  be selected and deleted together, as chores can.
- **Steps** are built once, with a name and an icon, and used in any routine, in the
  order chosen there. A step in use can't be deleted. They're made in the Steps list, or
  right from the routine editor: its *Add a step* box lists **＋ New step** first, which
  opens the step dialog on top of the routine. It also lists steps not yet in the
  routine, then chores, which become steps when picked. Typing a name that matches
  nothing offers *Create step "…"* with that name filled in. A step made there joins
  the routine at once. A step that is also one of the routine's people's weekly chores,
  on a day the routine runs, gets a quiet note under it (*Currently a chore for Henry,
  every day*), since it would show on the board twice; nothing has to be dismissed.
- **Ticked in the Chores widget.** A routine's card shows its steps, an *n/m* chip and a
  progress bar. Ticking the last step completes the chore. Unticking one undoes it and keeps
  the others. The card's own button still completes the whole routine at once (every step
  ticked), and undoing it clears the steps. Finishing a routine, either way, celebrates
  (when celebrations are on). With an end time, the card shows it (*by 7:20*, or
  *7:00–7:20* with a start time). Once done, the card shows only the streak
  (*5 🔥*) and, with an end time, *on time* or *late*.
- **Expiry:** a routine can expire a set time after its end time; then it turns red and
  only a parent can complete it (see *Chores that expire*).
- **Calendar routines:** the event title contains the routine's words (whole words by
  default, so "France" doesn't match "Francesca"), in the chosen calendars, in the next 14
  days. Each matching day gets a schedule pinned to it, due the chosen minutes before the
  event (an all-day event uses the routine's start time). The server keeps them in step
  with the calendar every 10 minutes, after a manual sync and after an edit: a moved or
  cancelled event's day goes (today's stays if it was done), and past days are hidden after
  2 days and deleted after 120. No display needs to be open.
- **Rewards:** steps never pay. *Every N days in a row, M clams* is paid once each time the
  streak reaches a multiple of N, however the routine was finished, as a history row of kind
  `streak` titled "*Morning: 5 in a row*"; a new run earns them again. A streak counts
  scheduled days only, and with an end time only a day finished by it: a late finish (or
  one ticked on a later day) is done but breaks the run. Vacation days are neutral: done, one counts; not done, it
  neither extends nor breaks the run. Changing when a routine runs (its days, or days to
  calendar events) keeps the run it had up to yesterday, and the new days count on from
  today; a routine handed to someone else starts a run of theirs.
- **Upgrading from the plugin** happens once, by itself (migration
  `schema30-importRoutinesPlugin`):
  - The plugin's steps, routines, recent ticks, calendar days and paid rewards move over,
    on the **same** chores and schedules, so history and streaks carry on.
  - Routine chores the plugin had lost come back too, without steps.
  - On each display, the plugin's spot becomes the Chores widget (unless that tab already
    had one), with the plugin's person as its people filter.
  - The plugin is removed. Its storage is kept for one release.

**Code:** `server/routes/routines.js` (routes, the calendar sync, the link to chores through
the chore events and `completeChoreSchedule`), `server/services/routines.js` (the rules,
pure and tested), migrations `schema29-routines` and `schema30-importRoutinesPlugin`;
on Family → Chores `RoutinesGroup.jsx`, `RoutineStepsDialog.jsx`, `ChoresPageBar.jsx`, `RoutineEditorDialog.jsx`,
`hooks/useRoutines.js` and `utils/routineSchedules.js` (which routine schedules the views
show); and in the Chores widget `RoutineSteps.jsx` and `utils/useRoutinesToday.js`.

### Metrics-ready history (issue #72)

Every `chore_history` row carries a **`kind`** (`completion`, `daily_bonus`,
`transfer_bonus`, `streak` (a routine's reward), `adjustment`, `missed`, `spent`), which makes reporting
computable:

- The nightly job **logs missed chores** (due-but-uncompleted regular chores get
  a zero-value `missed` row, before pruning) → completion/missed rates.
- **Spending is non-destructive**: reducing clams inserts a negative `spent`
  ledger row instead of deleting earned history, so "earned over time" never
  shrinks retroactively. Balances stay `SUM(clam_value)`.
- The metrics UI itself is the **Chore Metrics plugin** — stat tiles, streaks,
  an activity heatmap, top chores, and earned-vs-spent — built on the plugin
  platform rather than core and published via
  [jherforth/HomeGlowPlugins](https://github.com/jherforth/HomeGlowPlugins)
  (installable from the Admin Panel's GitHub tab).

**Code:** `schema20-choreHistoryKind.js`; missed logging in
`dailyBackgroundProcessing`; `kind` handling throughout the chore/clam routes
in `server/index.js`.

## Calendar

- Supports multiple sources simultaneously: **public ICS** links, **CalDAV**
  (with credentials), and **Google Calendar** (OAuth).
- A background **Calendar Sync Service** fetches each source on an interval and
  caches events in `calendar_events_cache`; the widget reads the cache, so the UI
  stays fast and works offline between syncs.
- Handles all-day and multi-day events; month and week views. When the month
  view starts on a fixed weekday, an optional **"Start calendar with current
  week"** mode (issue #127) anchors the grid to the current week and shows a
  configurable 1–8 weeks (default 4) instead of the padded calendar month.
- **Cross-calendar dedup**: the same real-world event synced from several
  sources is merged at read time (fuzzy title + time-tolerance match in
  `server/utils/calendarDedup.js`). In the day view, the merged event's bullet
  becomes a **pie of the calendars' colors** (winning calendar first, up to
  four wedges) with a tooltip naming them (issue #125). The bullet always uses
  calendar colors, so it keeps answering "which calendars is this on?"
- **Per-event Google colors** (PR #133): an event individually recolored in
  Google keeps that color in HomeGlow instead of inheriting its calendar's.
  Sync resolves the event's custom label color, else its `colorId` through
  Google's current eleven-color palette (`EVENT_COLORS` in
  `services/googleCalendar.js`; the API's `/colors` endpoint still returns
  pre-2016 hexes, such as near-white for Graphite). It stores both in the
  existing `raw_data` column, which `getCachedEvents` surfaces as
  `event_color` and `color_id`. Every view prefers `event_color` and falls
  back to `source_color`, so events left on a calendar's default color — and
  all non-Google sources — look exactly as before. No schema migration.
- **Event color in the editor** (issue #244): creating or editing a Google
  event offers the calendar's own color plus Google's eleven swatches
  (`EventColorPicker.jsx`), saved as the event's `colorId`. An edit sends the
  color only when it changed, so editing an event never touches a custom
  label it wears.
- **Return to today**: the period label is a button — tap it to jump back.
  Desktop also gets a 📅 button; on a phone the header has no room for one. The
  control stays live even when already on today: whether "today" is still today
  is only knowable at click time, so a label asserting it would go stale on a
  display left running past midnight.
- **Idle auto-return** (`calendarWidgetSettings.idleReturnMinutes`, per device,
  default 20 minutes, 0 disables): returns to today after that long without
  interaction, so a wall display left on last month stops looking current. Resets
  the date only, not the view.
- Credentials are encrypted at rest.

**Code:** `CalendarWidget.jsx`, `MonthDayCell.jsx`; backend
`services/calendarSync.js`, `services/appleCalDAV.js`, `services/googleCalendar.js`,
and the `calendar-sources` / `calendar-sync` / `calendar-events` routes.

## Photos

Three source types feed one photo widget:

- **Immich** — self-hosted photo server (API key + album); images streamed via
  `/api/photo-proxy`.
- **Google Photos** — via OAuth + the Photos **Picker** flow; picked media is
  downloaded locally (`google_picked_media`).
- **HomeGlow uploads** — images uploaded directly (including from a phone via the
  `/photos` page), stored in `homeglow_photos` + `server/uploads/`.

**Code:** `PhotoWidget.jsx`, `pages/PhotosUpload.jsx`; backend `services/googlePhotos*.js`
and the `photo-sources` / `photo-items` routes.

## Weather

- Current conditions + 3-day forecast with interactive temperature and
  precipitation graphs.
- **Three sources** (issue #57), chosen in Admin Panel → System → Connections:
  - **Open-Meteo**, the default: no API key, so weather works on a new install
    with nothing set up. Location by city/zip/coords. No air quality.
  - **OpenWeatherMap**: free API key, location by city/zip/coords.
  - **Home Assistant**: reads an existing `weather.*` entity, no API key needed.

  With no source chosen, an install that has an OpenWeatherMap key stored keeps
  using OpenWeatherMap. That's an install from before Open-Meteo, when
  OpenWeatherMap was the default. A source chosen in the Admin Panel always wins.
- Fetched **server-side**. Credentials stay on the server, and one upstream call
  is cached for every display rather than each tab fetching its own.

### What Home Assistant can and cannot supply

Home Assistant weather entities vary by integration, so the widget hides what is
missing rather than rendering blanks:

| Field | Home Assistant source | Notes |
| --- | --- | --- |
| temperature, humidity, wind | entity attributes | converted from HA's configured unit system |
| feels like | `apparent_temperature` | **not standard** — the row hides when absent |
| condition + icon | entity state | a fixed vocabulary shared with OpenWeatherMap |
| 3-day + hourly forecast | `weather.get_forecasts` service | falls back to the legacy `forecast` attribute on pre-2024 instances |
| **air quality** | — | **unavailable**; the AQI panel hides entirely |

Condition text is translated by HomeGlow from that shared vocabulary, so
forecasts read correctly in every supported language. OpenWeatherMap's own
localized description is preferred where it exists.

**Auto dark mode** no longer needs a weather provider at all: sunrise and sunset
are computed from coordinates (`GET /api/sun`), so the theme switches on schedule
with any weather source, or with nothing configured.

**Code:** `WeatherWidget.jsx`; `server/services/weather/` (`payload.js` defines
the shared contract, one module per provider, `sun.js` for the solar
calculation); `server/services/homeAssistant.js` for the connection.

## Screensaver (burn-in prevention)

- After a configurable idle timeout, an overlay activates in one of two modes:
  cycling through tabs, or a photo slideshow. Optionally goes full-screen.
- The photo slideshow has four layouts:
  - **Fit:** one photo at a time on black.
  - **Ambient:** one photo, with a blurred copy filling the bars.
  - **Collage:** photos tiled to fill the screen.
  - **Coffee Table:** prints dropped onto a table one at a time, every 1 to 20
    seconds (default 4), landing at an angle where the table was covered longest
    ago, so the pile keeps the whole screen covered. At most 22 prints stay;
    the oldest fade away underneath (`CoffeeTable.jsx`, `utils/coffeeTable.js`).
- **Show photo details** (Collage and Coffee Table): when each photo was taken,
  who is in it and where, as far as its source says.
  - **Immich:** gives all three.
  - **Google Photos:** only the date, because its Picker API shares no people
    or places.
  - **Uploaded photos:** none, because they're resized in the browser before
    upload, which drops the camera's data.
- **Press and hold a photo** (any layout, touch or mouse) to see it large with
  its details while the slideshow waits. A tap puts it back, and it goes back
  by itself after 20 seconds; that tap doesn't end the screensaver. Only a
  quick tap does: a press let go before the photo comes up does nothing
  (`PhotoLightbox.jsx`, `utils/pressHold.js`).
- Not mounted on mobile (phones lock themselves; see
  [Mobile Experience](../architecture/mobile-experience.md)).

**Code:** `ScreenSaver.jsx`, `ScreensaverCountdown.jsx`, timer logic in `app.jsx`.

## Touch gestures (wall displays)

- **Swipe with two fingers to change tabs** (Admin Panel → Displays →
  This Display, under Touch). Two fingers travelling sideways together go to the
  next tab (fingers moving left) or the previous one (moving right), in the
  dock's order, wrapping around at the ends. The fingers needn't land together:
  a second finger landing within 0.6 s of the first joins it, and each finger's
  travel counts from where it landed. One finger still scrolls and taps,
  and a pinch, a vertical drag or a slow drag is left alone. Ignored while
  Admin, the screensaver or a dialog is open.
- **Block pinch zoom**: gives the page `touch-action: pan-x pan-y`, so pinching
  or double-tapping no longer zooms the board by accident while scrolling still
  works.
- Both are this display's own settings, saved with the screensaver's, off by
  default, and never apply on a phone (no tabs there, and its owner may need to
  zoom).
- **Over plugins too.** A plugin is an iframe whose touches the dashboard never
  sees, so every plugin page is served with a small inert script
  (`server/utils/pluginFrameTouch.js`). Each plugin's wrapper posts it this
  display's settings; with swiping on, it reports two-finger touches back to
  the wrapper, which checks they came from its own frame and hands them to the
  same detector. With pinch zoom blocked, the plugin page gets the same
  `touch-action`.

**Code:** `utils/twoFingerSwipe.js` (detector, tab order, frame messages),
wiring in `app.jsx` and `PluginWidgetWrapper.jsx`, settings in
`utils/interfaceSettings.js`, UI in `AdminPanel.jsx`.

## Expanding a widget (wall displays)

- **Let widgets expand** (Admin Panel → Displays → This Display, under Expand
  widgets). A widget grows to the **top half** of the page, or to the **whole
  page** (dock included, but not the browser's own full screen), to show more,
  then goes back to its place on the grid. The rest of the page dims behind
  it; tapping the dimmed page puts the widget back, and so does Escape.
- **How to expand**, per display:
  - **Double-tap**: double-tap a widget for the top half, and again to put it
    back. So that a double-tap can win, a single tap on a widget's plain area
    (not a button, link or field) waits about a third of a second before it
    goes through; buttons act at once and never count. The browser's own
    double-tap zoom is turned off on those widgets.
  - **Button**: an expand button fades in at each widget's corner for a few
    seconds after the screen is touched. No tap is ever held back.
  - Either way, a widget at the top half shows a button that takes it to the
    whole page, and a button that puts it back.
- **Put back on its own** after a chosen time with no touch (1, 2, 5, 10 or 30
  minutes, or never; 2 by default), on a tab change, when the board is
  unlocked, and when expanding is turned off.
- **Choose widgets**: a folded list of the widgets turned on here, each with a
  switch, for a widget whose own taps or drags would fight with expanding.
  A plugin can leave itself out with `"expand": false` in its manifest.
- **The calendar** shows its month view while expanded and goes back to the
  tab's own view after. Its month/week switch still works while it is big,
  without changing the tab's saved view. Plugins are told their size through
  `HomeGlow.onExpand`.
- The widget is the same element lifted out of the grid, so it is never
  reloaded: a plugin keeps its state. Dialogs it opens still show above it.
- This display's own settings (in **This Display**, saved with the screensaver's), off by default,
  and never on a phone (each widget is already the width of the screen there).
- **Over plugins too.** The touch script every plugin page is served with
  (`server/utils/pluginFrameTouch.js`) reports touches (for the buttons and the
  auto-return) and, in double-tap mode, double-taps, holding single taps on
  the page's plain area as the dashboard does.

**Code:** `utils/widgetExpand.js` (settings, sizes, double-tap detector, frame
messages), `WidgetContainer.jsx` (expanding, held taps, buttons, timers),
`PluginWidgetWrapper.jsx` and `server/utils/pluginFrameTouch.js` (plugins),
`CalendarWidget.jsx` (month view), `ExpandWidgetsSettings.jsx` (Admin).

## Notifications (phones)

HomeGlow can tell a phone when a chore or routine is done, or someone finishes
all of today's chores, even with HomeGlow closed, and pass on what a plugin has
to say. Everything is set up in **Admin Panel → System → Notifications**, one
page with three ways of delivering the same messages:

- **Browser notifications** (the default, enough for most households). A
  device turns them on from itself, which asks the phone's permission. The page
  shows this device's card, then every device that has them on, with a test and
  a way to turn them off from any device. Deleting a device turns its
  notifications off.
- **ntfy**, for more: the free ntfy app (Android, including the F-Droid build,
  and iPhone), on ntfy.sh or a self-hosted server. Turn it on, give the server
  and an optional access token (stored encrypted, never shown again), then add
  a topic for each phone. New topics get a long random name; on ntfy.sh, where
  anyone who knows a topic can read it, the dialog says so. ntfy needs no HTTPS
  and no web app on the Home Screen, only that the server can reach ntfy.
- **The Home Assistant app**, when Home Assistant is connected (System →
  Connections): every phone with the Companion app is listed, and a switch turns
  each one on. Messages go through Home Assistant's `notify.mobile_app_*`
  actions; only a title, a message, a tag, the tap address and (for urgent
  ones) the alarm sound are ever sent.

Common to all three:

- **Each recipient chooses for itself** (a device, a topic, a phone): which
  events, which plugins, and about whom (everyone, or chosen family members).
  The phone's own quiet hours (Focus, Do Not Disturb) decide when it makes a
  sound. Completions by one person close together update one notification
  ("Ava finished 3 chores") in a browser and the Home Assistant app, rather
  than stacking up.
- **Plugins can send a message too**, when their manifest declares `"notify":
  true` (a poll closed, the brisket is ready). They are listed under
  **Messages from:** for each recipient, which hears only the ones it ticks;
  each starts unticked. A plugin can say whom a message is about, and a
  recipient's "About" choice then applies. Five a minute and 30 an hour per
  plugin. See the plugin guide, "Sending a notification".
- **Urgent:** a plugin can mark a message urgent, for what can't wait. It rings
  through silent mode where the way of delivering allows: Android's alarm
  sound and an iPhone critical alert through the Home Assistant app (the
  iPhone's owner must allow Critical Alerts for it), ntfy's top priority, and
  high urgency for browser push.
- **A tap opens HomeGlow.** For ntfy and the Home Assistant app that is the
  **Address a tap opens** at the top of the page (`NOTIFY_OPEN_URL`), which
  starts as the address Admin is open on until saved.
- Messages are in the language the recipient was set up in (English or
  Spanish). Each recipient shows how its last message went.

Browser notifications in more detail:

- **Needs HTTPS.** Browsers only allow push on a secure page, so a HomeGlow
  opened at `http://192.168.…` can't have them; the page then points to ntfy
  and the Home Assistant app. On iPhone and iPad (iOS 16.4 or later), HomeGlow
  must be added to the Home Screen and opened from there, which is why
  HomeGlow is an installable app (a web app manifest and icons). Away from
  home, a notification still arrives; opening HomeGlow then needs whatever
  remote access the household has.
- Messages go through the phone's own push service (Apple's, Google's or
  Mozilla's), encrypted end to end, so the service can't read them. The server
  signs them with a key pair it makes on first use; the private half is stored
  encrypted with `ENCRYPTION_KEY`. It only ever sends to those push services.
  `HOMEGLOW_PUSH_CONTACT` sets the contact address the push services see (by
  default, the project's GitHub page).

In the public demo, sending (tests, and ntfy's connection, which holds a
credential) is turned off.

**Code:** `server/services/notifications.js` (who hears what, the wording,
browser push, and the channels), `server/services/ntfy.js`,
`server/services/haNotify.js`, `server/routes/notifications.js`,
`server/routes/ntfy.js`, `server/routes/haNotify.js`, `client/public/sw.js`
(shows a browser notification, handles a tap),
`client/src/utils/pushNotifications.js`, `client/src/components/NotificationsTab.jsx`
and the components it uses (`DeviceNotifications.jsx`, `NtfyConnection.jsx`,
`NtfyTopics.jsx`, `HaNotifyPhones.jsx`, `NotificationAudience.jsx`).

## Vacation mode

- A **household** setting (Admin Panel → Family → Vacation; issues #121, #230)
  for when the family is away. On every display, the screensaver becomes a
  playful vacation animation (vacation emoji pop up from behind the dock like
  popcorn and fall back out of view), chore due-time chimes are muted if "mute"
  is on, and a subtle 🏖️ badge shows top-right while active.
- Stored as the household `vacation_mode` setting. Each display reads it on
  load and rereads household settings every 5 minutes, so vacation turned on
  at one display reaches the others without a reload. (Before #230 the display
  side lived in each browser's `localStorage`, so only the display it was
  turned on from changed; that copy is no longer read.)
- **PIN-protected:** when an admin PIN is set, switching vacation on, or moving
  its dates while it is on, asks for the PIN, even on a display that remembers
  it, because it pauses chore tracking for the whole house. Turning it off, or
  changing only the chime setting, does not ask.
- **Optional date range**: start/end pickers appear when enabled. A bounded
  vacation activates and **auto-expires** on its own (chimes, badge, and the
  vacation screensaver all key off "active today", not just the toggle).
- **Metrics-aware** (issue #72): the same `vacation_mode` setting drives the
  server. While active, the nightly job **skips
  missed-chore logging** (days off never count against completion rates) and
  the Chore Metrics plugin treats vacation days as neutral, **bridging
  streaks** across them. Date-bounded vacations bridge past gaps permanently;
  the plain toggle protects streaks while it stays on.

**Code:** `VacationScreensaver.jsx`, settings in `utils/interfaceSettings.js`,
gates in `app.jsx` (sound scheduler + screensaver render), UI in `AdminPanel.jsx`.

## Custom widgets (plugins)

- Upload self-contained HTML widgets through the Admin Panel, or install from the
  `HomeGlowPlugins` GitHub repo. They render in sandboxed iframes, receive the
  theme via URL params, and can share the app stylesheet.
- Admin → Plugins lists the repository's plugins by itself on opening (Refresh
  reads it again), in their categories, each with its version. Beside each one,
  as for themes: **Install**, **Update to …** or **Up to date**, decided by
  comparing the installed file with the repository's (its git sha). An installed
  plugin with a newer copy in the repository says so in Plugin Settings, with an
  **Update** button (issue #273).
- **Permissions** (issue #402): a plugin can ask for the microphone in its
  manifest. The store says so before install, and the plugin gets it only once
  an admin switches it on in its settings (with the admin PIN when one is
  set). Only that plugin's frame may then ask the browser; plugins hear speech
  through the browser's speech recognition, never raw audio, and only over
  HTTPS. An update asking for something new starts with it off, and switching
  it off reaches every display within seconds.
- See the dedicated [Custom Widget Development](../guides/custom-widgets.md) guide.

**Code:** `PluginWidgetWrapper.jsx`, backend `/api/widgets*` routes, and
[`server/widgets/README.md`](../../server/widgets/README.md).

## Home Assistant panels (issue #252)

- **Admin → Dashboard → Home Assistant** builds panels of tiles for Home
  Assistant devices, with no code: pick devices (searchable, grouped by area),
  or start a panel from an area in one click; set each tile's label, icon, size
  (1×1 to 2×2, or a long tile across the panel's whole width), "view only",
  "press and hold", whether it shows its state, and "show only when…" another
  entity is in a given state. Several entities of one kind on one tile work
  together.
- **Size on the dashboard.** The builder picks the panel's size in grid squares
  (1–12 × 1–12, down to a single button), with a "fits best" suggestion, and a
  live preview draws it at that size in the current theme. A new panel starts
  at that size; changing it on a panel already placed resizes it on every
  display it is on (unless turned off), and each display redraws within seconds
  (household sync, #325). Tiles fill the card at any size.
- **Look.** Classic, or Bold: big centered icons, solid "on" tiles, fills for
  dimmers and shades, and icons that move while on (a switch turns the motion
  off; reduced-motion settings always do).
- Each panel is a plugin (`ha-<name>.html`), placed on tabs like any other, and
  stored in the database (`ha_panels`), so it survives upgrades. One template
  (`server/ha-panels/template.html`) draws every panel from its recipe, so a
  HomeGlow update improves them all.
- Tiles by kind: lights (tap; drag to dim), switches, fans (a fan with up to
  six speeds steps through each one per tap and then off; one with more, or
  with smooth speed control, gets a slider), shades
  (top half opens, bottom closes, drag for position), scenes and scripts, a
  thermostat (− / + and mode), media players, locks, alarms, vacuums, selects,
  numbers, camera snapshots, and read-only sensors, people and the sun. The
  theme's accent, button and meter roles color them; they reflow from a grid
  to a compact list in small widgets.
- **The token never leaves the server.** Panels talk only to HomeGlow, which
  checks every read and press against the panel's own recipe: only its
  entities, only actions that fit each one, values clamped, 10 presses a second
  at most. One WebSocket to Home Assistant (`subscribe_entities`) keeps a live
  copy, so panels polling every 2 seconds cost Home Assistant nothing; REST
  covers for it when the link is down.
- **Locks, alarms, garage doors and gates** always need press and hold.
  Unlocking, disarming and opening a garage door also need the household PIN,
  unless the display remembers the admin PIN or the household turns PIN
  protection off in the builder.
- A display can show panels without operating them: each panel declares an
  "Operate Home Assistant devices" control for Control Limits. A display set to
  Wall display hides it too, unless that display is excepted.
- Panels can be duplicated, copied as text and imported into another HomeGlow
  (with a step to swap entity ids), and the builder lists what panels did.
- Hand-written plugins get the same access by declaring `homeAssistant`
  entities in their manifest (Plugin Development guide, §5a), or a whole
  domain (not locks, alarms, covers or cameras). Media players add their
  library: browse and search through Home Assistant, play by key (never a
  content id), seek, shuffle, album art (issue #264) and grouping speakers to
  play in step; and a plugin with a
  media server of its own (Jellyfin) may play addresses on that server only.
  The Music plugin in HomeGlowPlugins is built on these.

**Code:** `HomeAssistantPanels.jsx`, `utils/haPanelBuilder.js`; backend
`routes/haPanels.js`, `services/haPanels.js` (rules), `services/haLive.js`
(live link), `ha-panels/template.html`.

## Backup & restore

Everything HomeGlow holds (the database, the encryption key in use, and the
uploaded photos, sounds and themes) can be saved to one `.tar.gz` file and
restored from one, on the same server or on a new one when moving.

All of it is in **Admin → System → Connections**, under **Backup & restore** at
the foot of the Google account card:
- **A backup file** (issue #305) needs no account:
  - **Download backup** saves the file. It holds the key to every stored
    password and token, so when an admin PIN is set the server asks for it.
  - **Choose backup file** uploads one (up to 4 GB) to restore it.
- **Google Drive** (#304) appears in the same box once a Google account is
  connected. It makes the same file every night, keeps the newest 14, and
  restores from any of them.
- **One status for both.** A staged restore, Restart now and Roll back show
  once at the top of the box, whichever way the restore was staged.
- **A restore is staged, then applied on restart.**
  - It is checked first: the manifest's database hash, SQLite's integrity
    check, and a backup from a newer HomeGlow is refused.
  - The current data is saved, so the restore can be rolled back.
  - Nothing changes until **Restart now**. HomeGlow exits, and Docker's
    `restart: unless-stopped` brings it back with the restore applied. The
    data replaced is kept in `data/replaced-data/`.
- **The encryption key.** When the server's `ENCRYPTION_KEY` is set (the
  Proxmox installers set it in `/opt/homeglow/.env`) and differs from the
  backup's, the restore is refused, since the restored passwords and tokens
  would be unreadable. Set `ENCRYPTION_KEY` to the backup's key (the
  `.encryption-key` file inside the archive), restart, and restore again.
- **Behind your own reverse proxy,** its upload limit applies to a restore too
  (Cloudflare's free plan stops at 100 MB). The bundled nginx allows 4 GB on
  `/api/backup/local/`.

**Code:** `server/routes/localBackup.js`, `server/routes/driveBackup.js`,
`server/services/googleDriveBackup.js` (the archive), `server/services/driveRestore.js`
(staging and the start-up step), `server/utils/tarArchive.js`;
`client/src/components/BackupRestoreSection.jsx`, `GoogleDriveBackupSection.jsx`,
`RestoreStatusAlerts.jsx` (shared).

## Admin Panel & PIN

- The gear icon opens `AdminPanel.jsx`, the single place to configure everything
  above.
- Access can be gated by an optional **PIN** (on-screen pad or keyboard entry),
  hashed in the `admin_pin` table.
- **Changing or removing the PIN** asks for the current one first, even on a
  display that remembers it. The server checks it too. A forgotten PIN can only
  be reset on the server itself, with `reset-admin-pin.js`; see
  [Deployment](../guides/deployment.md#resetting-a-forgotten-admin-pin). The PIN
  prompt and Admin → Security both point there.
- **User display order** (issue #134): Admin → Family → Users controls what order family
  members appear in — drag a row on desktop, or use the up/down arrows, which
  are the primary control on touch screens since HTML5 drag events never fire
  there (tab reordering works the same way). The order is stored on the user
  (`sort_order`) and applied by `GET /api/users`, so the dashboard chore
  columns, assignment dropdowns, and transfer/split pickers all follow it.
  The `bonus` pseudo-user is pinned.
- **Default avatars** (issue #132): besides uploading a photo, users can pick
  from a built-in bank of flat SVG avatars — mom/dad/girl/boy in five skin
  tones plus fun characters (cat, dog, fish, alpaca, chicken, dino, robot,
  unicorn, frog). Bundled in `server/assets/avatars/` (regenerable via
  `server/scripts/generateDefaultAvatars.js`), seeded into
  `uploads/users/defaults/` at startup, and picked via the "Choose" buttons in
  User Management.

**Code:** `AdminPanel.jsx`, `PinModal.jsx`, backend `/api/admin-pin*` routes.
