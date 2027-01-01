# HomeGlow v 2.1 Changelog

## 🎉 Recent Updates

HomeGlow 2.1: 17 changes from five contributors. Most of them are about bonus chores, and HomeGlow now speaks French.

- **Bonus chores** can be split among several people, or offered only to the ones you pick.
- **Chores every 2, 3 or 4 weeks** on the weekdays you choose.
- **French** joins English and Spanish.
- **Plugins can ask for the microphone,** and it stays off until you switch it on.
- **A setup guide for beginners,** in plain English.
- **Holding a photo** in the screensaver no longer turns it blue or drops you back to the dashboard.

---

## New Features

### Chores
- **Split a bonus chore's Stars** (#407, #410 — **@adamecker**). Hold (or right-click) a bonus chore and pick two or more people.
  - Each person gets a share and ticks their own. 7 Stars between two is 4 and 3.
  - Transfer it back to the bonus pool to undo the split. Shares already ticked stay earned.
- **Offer a bonus chore to some people only** (#404 — **@twlewisut**). **Who can take this**, in the chore's own dialog, keeps the mowing for the older kids. Nobody picked means everyone.
- **Every 2, 3 or 4 weeks, on set weekdays** (#409, suggested by **@twlewisut**), such as every other Sunday.
  - In an off week the chore doesn't show, doesn't hold up the daily bonus, and isn't marked missed.
  - Ticking it late doesn't shift the weeks.
- **A bonus chore must be worth at least 1 Star** (#417 — **@freezeeedos**, #420). One worth nothing could be listed but never claimed. Admin now says what's needed.

### Languages
- **French** (#416 — **@freezeeedos**, #418), along with many labels that used to stay in English in every language. The French began as a machine translation, so corrections from fluent speakers are welcome.
- A few Spanish corrections (#418).

### Plugins
- **The microphone, with your permission** (#406, suggested by **@twlewisut**). A plugin can ask for it, and the store says so before you install.
  - It's off until you switch it on in the plugin's settings in Admin, with the admin PIN if you have one.
  - It needs HTTPS, and the display's browser asks too. The browser may send the audio to its maker to turn it into text.

### Getting started
- **[Start Here: Your First HomeGlow](https://github.com/jherforth/HomeGlow/blob/main/docs/guides/first-time-setup.md)**, a step-by-step guide for people who aren't technical (#414 — **@adamecker**).
- **A livelier demo,** with a family calendar, photos and a prize one chore away (#415 — **@adamecker**).
- **Google Calendar setup** explains why a connection can stop after 7 days and how to prevent it, and covers the simpler Personal mode (#411, #412 — **@adamecker**).

---

## Fixes

- **Screensaver** (#419): holding a photo no longer selects it and tints it blue. Letting go a little early no longer exits; only a quick tap does.
- **Chores:** the nightly cleanup no longer deletes a chore just because it has no schedule. That could also take a follow-up rule or a calendar routine with it (#408).
- **Calendar:** **Refresh** in the dock syncs your calendars before it reloads, so new events show right away (#398 — **@adamecker**).
- **Stacks:** a Stack showing a plugin opens on double-tap, as the others do (#396 — **@jasonstantler**).

Thanks to **@mrramam** for reporting the split-chore bug fixed in #410.

## In the plugin and theme repositories

- **Updated plugin:** Calendar Agenda can show the drive time next to an event's location (**@adamecker**).
- **New themes:** Christmas Lights, Candy Cane Lane and Cozy Fireplace (**@adamecker**); Advent, Christmas, Christmas Morning, Easter and Easter Egg Hunt.

---

## 📝 Notes

**Back up before upgrading.** Migrations run on start. **Admin → System → Connections → Download backup** saves everything to one file.

**Upgrading** is a pull of the new images:
```bash
docker compose pull && docker compose up -d
```

- **Bonus chores worth 0 Stars** no longer show on the dashboard. They aren't deleted: find them under **Family → Chores → Schedules → Bonus chores**, then give them Stars or assign them to someone.
- **Scripts that use the API:** creating an unassigned schedule for a chore worth 0 now gets `400`.
- **Chores the old nightly cleanup deleted** don't come back with the upgrade. Restore a backup or add them again.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 2.0 Changelog

## 🎉 Recent Updates

HomeGlow 2.0: 63 changes from four contributors, and a new shape for the parts you use every day.

- **The Admin Panel** is rebuilt, and chores, routines and schedules share one page.
- **Stacks, display Modes and takeovers** let one wall display do more without moving a widget.
- **Chores** get a schedule board for each person with a week calendar, a schedule wizard, and "once a week, any day".
- **Points are Stars ⭐** by default, and a household can give them any name and emoji.
- **Every display stays in step:** a change on one shows on the others within seconds.
- **Weather works out of the box** with Open-Meteo, with no API key.
- **Security:** plugins are walled off from HomeGlow and from each other, and the admin PIN is hardened.

---

## New Features

### The Admin Panel, rebuilt (#342, #343, #344, #360, #361, #365)
- **One size, a sidebar of sections.** On a phone it's a list you tap into, with a back button. — **@mrramam**
- **Family → Chores** is one page with five tabs: Chores, Routines, Schedules, History and Settings (#365 — **@mrramam**).
  - Routines and their steps live here now (#360, #361).
  - A search, and chips to choose whose rows show.
  - Old links and bookmarks land on the right tab.
- **Installed plugins** fold into a list, one open at a time (#376 — **@adamecker**).
- **Prizes:** search the list, and pause a prize to take it out of the store for a while (#366 — **@mrramam**).
- **The proxy whitelist** is a list of chips at the top of **System → Connections** (#332).
- **Mirror mode:** from **Displays → Devices**, open another display's dashboard on your own device and change its layout and settings from there (#375, #381 — **@adamecker**).

### Stacks, display Modes and takeovers (#378, #384) — **@jasonstantler**
- **Stacks:** several widgets in one spot, flicked between, like a phone's Smart Stack.
  - Make one by holding a widget over another in **Move/Resize**, or under **Dashboard → Widgets → Stacks**.
  - A Stack can bring a widget to the front while something in Home Assistant is on: the grill card while the grill is lit.
- **Move widgets between tabs:** drag one onto a dock tab or to the screen's edge. A long press offers Move to tab, Duplicate to tab, Widget settings, and Remove with Undo.
- **Display Modes** (**Displays → Modes**): Morning, Dinner, Night…
  - Each turns on by a schedule or from Home Assistant, such as a phone's next alarm.
  - A mode can start on a tab, dim the screen, and change what each Stack shows.
  - Home Assistant can see and set the mode, through a helper HomeGlow creates.
- **Takeovers:** a widget can take over half or all of the screen while a Home Assistant rule is on, then hand the wall back. Plugins can raise their own.

### Chores
- **Schedules by person, with a week calendar** (#353, #355 — **@jasonstantler**, **@mrramam**).
  - Each person's week, Sunday to Saturday, marked ✓ done, ✗ missed and ⏳ waiting.
  - Their chores are grouped by schedule. Drag a chore to move it.
- **A schedule wizard** beside the picker, asking "How often?" one step at a time (#364, #367).
- **Once a week, any day** (#362, #364, #369): due by Saturday, done whichever day suits, and back by itself the next week. It holds up the daily bonus only on its last day. "Any day" also works for longer spans.
- **Schedule a chore as you create it,** for one person or several (#370). The widget's **Add chore** opens the same dialog as Admin (#382 — **@adamecker**).
- **Points are Stars ⭐, and yours to name** (#394). **Family → Chores → Settings → Rewards** sets the name and the emoji. A name you choose shows as written in every language.
- **Give a chore back to the bonus pool** from the widget's Transfer dialog (#372 — **@adamecker**).
- **Instant taps:** a ticked chore flips at once, with no spinner (#324 — **@adamecker**).
- **Chore cards** give the description the whole card, and a column cut off at the edge fades out (#341 — **@mrramam**).

### Routines
- **"Add a step"** searches your steps and chores, and makes a new step on the spot (#357 — **@mrramam**, #358).
- **The end time is on the card** ("by 7:20"), and a late finish breaks the streak (#359 — **@mrramam**).
- **Copy a routine** for someone else (#359 — **@mrramam**).
- **The card's button** finishes the whole routine while steps remain, and folds the steps away once it's done (#374 — **@mrramam**, #380 — **@adamecker**).

### Every display in step (#339, #377)
- A change on one display (a chore ticked, a prize approved, vacation turned on) shows on the others within 15 seconds, or within a second where the live event stream reaches the browser.
- Plugins hear about their own storage changes without polling (#377 — **@adamecker**).

### Wall displays
- **Display dimming** darker than the panel's own backlight, for the night hours you choose, for the household or one display (#334 — **@adamecker**, #352 — **@mrramam**).
- **Pixel shift:** the dashboard drifts a few pixels every few minutes, against image persistence (#337 — **@adamecker**).
- **Save layout:** one button ends Move/Resize, instead of Lock Layout in the dock (#336).
- **The dock hides while a dialog is open** (#383 — **@adamecker**).
- **One header for every widget,** with quieter refresh rings and buttons (#348 — **@mrramam**).
- **More room for events and chores:** a one-line day header in the calendar's week view, and less chrome around chores (#349 — **@mrramam**).

### Photos and the screensaver
- **Coffee Table:** prints drop onto a table one at a time, as if tossed there (#340).
- **Photo details on Collage** (#340), and **uploaded photos show when and where they were taken**, with the place looked up offline (#354 — **@mrramam**).
- **Press and hold a photo** to look closer (#373 — **@mrramam**).

### Weather
- **Open-Meteo** is a provider that needs no API key (#389 — **@adamecker**), and the default for new installs (#390).
- The forecast carries the chance of rain and the UV index (#385, #389 — **@adamecker**).
- The demo shows live weather for New York City (#391).

### Home Assistant panels (#345, #346, #371) — **@jasonstantler**
- Tiles fill the card, with exact sizes down to 1×1, a **Bold** look, and fan speeds (#346).
- Tiles sit in one row when they fit, up to 12 across (#371).
- The builder's preview no longer crowds out the tile editors (#345).

### Plugins and themes
- **A new plugin is switched on and placed on the tab you're viewing** (#388).
- **Themes:** particles can swing and blur, in theme manifest version 10 (#338 — **@adamecker**). The theme guide covers heading capitals (#351 — **@mrramam**).

---

## Fixes

- **Calendar:** an all-day event shows on the household's date on every display, whatever the display's time zone (#327).
- **Chores:**
  - A recurring bonus chore someone took goes back to the bonus pool overnight (#386 — **@adamecker**).
  - The nightly reset leaves a person's own any-day chore with them (#369).
  - A new chore's points value can be cleared while typing (#331 — **@adamecker**).
  - The schedule count on a chore jumps to its schedules (#330 — **@adamecker**).
- **Plugins:** a plugin page's own scripts load, and it may ask for the location (#323).
- **Admin:** a renamed tab keeps its label, and other follow-ups to the redesign (#343 — **@mrramam**, #344).
- **Dimming** keeps the scrollbar's space, so the dock doesn't shift (#352 — **@mrramam**).

## Security

Thanks to **@mrramam** for the reports behind most of these.

- **Plugins are walled off** from HomeGlow and from each other (#320, #326).
  - Each plugin runs in a sealed frame with a token of its own.
  - A plugin reaches only its own storage, settings and notifications, the reads the plugin guide lists, and the proxy.
  - `/widgets/` serves only installed plugins.
  - Published plugins need no change.
- **The admin PIN** (#329, #350, #366):
  - it's stored salted, and five wrong guesses start a wait;
  - restores and rollbacks check it on the server;
  - changing or removing it takes the current one;
  - **Security → Forget PIN on this device** makes one display ask again (**@mrramam**).
- **Writes from other websites are refused** (#329).
- **Only the admin PIN chooses a display's Home Assistant mode helper** (#384).
- **The README says plainly** that HomeGlow is for a trusted home network, not the open internet (#329).

## Maintenance

- A `:latest-test` image is built from `main` each night, when it changed and its tests passed (#379).
- Dead code removed after a code audit (#395).

## In the plugin and theme repositories

- **New plugins:** Family Lists and Meal Choice (**@adamecker**), Weather Scenes and Grill (**@jasonstantler**).
- **Updated plugins:**
  - Weather Glance gets the chance of rain, day summaries, weather alerts and the UV index; Sports Scores can use ESPN with no key (**@adamecker**).
  - Polls, Countdown and Rolling Weekly Menu get the shared widget header (**@mrramam**).
  - NewsTicker 1.0.1 works with the walled-off plugins.
- **New themes:** Morning Paper, Night Owl, Fern, Playroom Pop, Harbor Fog, Glacier, Harvest, Storm and Halloween (**@adamecker**). Reef and Starship get preview pictures (**@mrramam**).

---

## 📝 Notes

**Back up before upgrading.** Migrations run on start. **System → Connections → Download backup** saves everything to one file.

**Upgrading** is still a pull of the new images:
```bash
docker compose pull && docker compose up -d
```

- **Points become Stars ⭐.** To keep clams, open **Family → Chores → Settings → Rewards**, type *Clams* and pick 🥟. The API and plugin events still say `clam`.
- **Plugins:**
  - Published plugins keep working, with their saved data.
  - Update **NewsTicker** to 1.0.1 from the plugin store.
  - A plugin you wrote yourself may need a change: a call to a core route the plugin guide doesn't list now gets `403`, and its `localStorage` from before the upgrade isn't carried over.
- **Writes from another website are refused.** Scripts, curl and Home Assistant are unaffected. A dashboard served from another host goes in `CORS_ORIGINS`.
- **Admin PIN:** your PIN keeps working. Changing or removing it now asks for the current one.
- **Routines with an end time:** a day finished late no longer counts toward the streak, so a current run that includes one gets shorter.
- **Weather:** an install with an OpenWeatherMap key keeps using it. One without a key gets Open-Meteo.
- **Routines in Admin** moved to **Family → Chores → Routines**. Old links land there.
- **The Harvest theme** needs 2.0 for its falling leaves.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.10 Changelog

## 🎉 Recent Updates

The biggest HomeGlow release yet: 87 changes from four contributors.

- **Themes** become packages you install, and a theme can follow the weather.
- **Home Assistant** gets panels you build in the Admin Panel, with no code, and plugins can play music.
- **Routines** move into the core.
- **Chores** can expire, hand on a follow-up, and show a week of stars.
- **Phones** can get notifications, through the browser, the ntfy app or the Home Assistant app.
- **Backups:** the whole household can be saved to a file or to Google Drive, and restored from either.
- **The Admin Panel** is regrouped by what you're managing.
- **Security:** a round of hardening across uploads, the proxy, plugins and the Proxmox installer.

---

## New Features

### Themes and appearance (#223, #225, #226, #229, #231, #238, #239, #247, #248)
- **Household look, per-display overrides.** — **@mrramam**
  - **Admin → Look** sets the look for the whole household, and any display can override any part of it.
  - The first time each display opens 1.10, it keeps exactly the look it had.
- **Personalize:** an accent color, your own background (a color, gradient or photo), and how see-through the cards are. — **@mrramam**
- **Install themes.** — **@mrramam**
  - **Admin → Look → Themes → Get themes** installs from the [HomeGlowThemes](https://github.com/jherforth/HomeGlowThemes) repository.
  - **Add a theme folder** installs one you've made.
  - **Reef and Starship now live there.** See the upgrade notes.
- **Weather scenes:** a theme can show a different scene for the weather outside. Admin previews each one on the display.
- **Celebrations bring the theme's cast:** a theme can send a few of its own pictures across the screen with the confetti (#271). — **@mrramam**
- For theme authors: flybys that curve, orbit and bend the scene behind them, pictures that flex, and frames that saturate as well as blur (#240, #242, #249, #283, #299, #300). — **@mrramam**

### Home Assistant panels (#252, #257)
- **Admin → Dashboard → Home Assistant** builds panels of tiles for your devices, with no code.
  - Pick devices, or start from an area in one tap.
  - Choose each tile's label, icon, size, "view only", "press and hold", and "show only when…".
  - A live preview shows the panel in your theme.
- **Each panel is a widget** you can place on any tab.
- **Locks, alarms and garage doors** always need press and hold. Unlocking, disarming and opening them asks for the PIN.
- **The Home Assistant token never leaves the server.**

### Home Assistant music for plugins (#265, #266, #267, #268, #269)
- Plugins can browse and search a speaker's library, play, seek and shuffle, show album art, and group speakers to play in step. They can also play from your own media server, such as Jellyfin.
- The **Music** plugin in HomeGlowPlugins is built on this.

### Routines, in the core (#278)
- **Admin → Family → Routines:** checklists of steps a child ticks off in the Chores widget.
  - They run on chosen weekdays, or on the days of matching calendar events ("Get ready for soccer").
  - Rewards are paid at streak milestones.
- **Moving from the Routines plugin is automatic.** Steps, routines, ticks, calendar days and rewards carry over, on the same chores, so history and streaks continue.

### Chores
- **Chores that expire (#279, #280, #281).**
  - A chore can expire at its due time, or a set time after.
  - Once expired it turns red and stops chiming, and only a parent (with the PIN) can mark it done.
- **Follow-up chores (#243):** "Then give **Unload the dishwasher** to **Liam**, after 2 hours."
- **A week of stars, and one person's history (#292, #293):** a 7-day row of stars on the chore card, and a History view for one person's record of one chore. — **@mrramam**
- **Chore history in Admin** can be filtered, sorted and grouped (#255). — **@mrramam**
- **Faster setup:**
  - one schedule for several people at once (#237, building on @adamecker's #234);
  - bulk delete (#260 — **@adamecker**);
  - your own emoji as an icon (#270 — **@adamecker**);
  - a folded icon picker with a Sports group (#245).
- **Prizes can have a description,** shown in the prize store (#315). — **@mrramam**

### Notifications on phones (#286, #307, #309)
- **Admin → System → Notifications**, one page with three ways to deliver:
  - **browser notifications** on a phone or computer (needs HTTPS);
  - **ntfy**, on ntfy.sh or your own server;
  - **the Home Assistant Companion app.**
- Each device, topic or phone chooses which events, which plugins, and about whom.
- Plugins can send their own messages, and mark one urgent to ring through silent mode.
- Browser notifications and plugin messages: **@mrramam**

### Backup & restore (#304, #305, #306, #308)
- **Admin → System → Connections → Backup & restore.**
- **Download backup** saves everything (the database, the encryption key, photos, sounds and themes) to one file.
- **Choose backup file** restores one, on this server or a new one. It's checked first, the current data is kept so you can roll back, and nothing changes until **Restart now**.
- **With a Google account connected,** HomeGlow also backs up to Google Drive every night and keeps the newest 14.
- Google Drive backup: **@adamecker**

### Wall displays
- **Expand a widget** to the top half or the whole screen, by double-tap or a button, then put it back (#290 — **@jasonstantler**).
- **Swipe with two fingers to change tabs**, and **block pinch zoom** (#284 — **@jasonstantler**).
- **Hide the dock when idle** (#261 — **@mrramam**).
- **The admin panel is regrouped** into Dashboard, Look, Displays, Family, Security and System (#236). Old links still land in the right place.
- **A badge says when a newer release is out** (#221).
- **A display left open across an update** reloads into the new build instead of breaking (#285 — **@mrramam**).

### Plugins
- **The plugin store** groups plugins by category, with a search (#224, #227).
  - It shows each plugin's author and version, and offers **Update** when a newer copy is out (#222, #273, #274).
  - It reads plugins in folders at any depth, ready for the plugins repository's new layout (#291).
- **Plugins match the widgets beside them,** with rounded corners at the card opacity (#272 — **@mrramam**), and each installed plugin's heading is a full-width band (#282).
- **Calendar:** pick a Google event's color in the editor (#244, #246).

---

## Fixes

- **Chores:**
  - The daily bonus is decided by the day being completed (#294), and is paid when someone's last open chore is taken off their day (#298, #302). — **@mrramam**
  - Sticky schedules appear the day they're set up (#256, #259).
  - A display in another time zone shows the household's chore day (#318). — **@mrramam**
- **Calendar:**
  - A failed sync keeps the cached events, and the sync interval sticks (#295). — **@mrramam**
  - A refresh keeps the events on screen (#296). — **@mrramam**
  - All-day events saved from the editor stay all-day (#216).
- **Photos:**
  - An Immich album's photos are picked from the whole album, not just its first 1,000 (#287).
  - Photos over 1 MB upload (#253). — **@mrramam**
- **Layout:** layouts no longer overlap when converted between 12 and 8 columns, and a save no longer nudges widgets nobody moved (#214, #217 — **@adamecker**).
- **Admin:** a Save refused for a missing tab now shows where the tab goes (#289). — **@mrramam**
- **Other fixes:**
  - Google calls give up instead of hanging (#254 — **@mrramam**);
  - Chrome's prerendered pages draw their scenery (#262 — **@mrramam**);
  - device reads are never served stale from the browser cache (#219 — **@mrramam**);
  - the Home Assistant panel preview works behind nginx (#258).

## Security

Thanks to **@mrramam** for a thorough audit.

- **Uploads:**
  - Profile pictures and photos are typed by their bytes, not the name or type the browser sends.
  - Files under `/Uploads/` can't run script in HomeGlow's origin (#311).
- **Plugins:**
  - Plugin storage paths can't reach `Object.prototype`.
  - Storage `increment` respects the 500-key cap.
  - The proxy follows a redirect only to another whitelisted host.
  - A GitHub install fetches only from the plugin repository (#319).
- **The proxy and the event stream:**
  - The proxy guide names `targetUrl`.
  - The Liturgical Day host is written into the proxy whitelist once, so an admin can remove it.
  - Event streams are capped (#313).
- **Google:** the OAuth callback page escapes what it shows, and takes its message only from HomeGlow's own popup (#312).
- **Proxmox installer:** Docker comes from its signed repository, and `.env` (which holds `ENCRYPTION_KEY`) is readable by root only (#314).
- **Logs and CI:**
  - No secret reaches the log at `info` (#250).
  - CI actions are pinned to commit SHAs, and installs use `npm ci` (#316, #317).
  - CI catches duplicate or edited migrations (#301).

---

## 📝 Notes

**Back up before upgrading.** Migrations run on start. 1.9.1 has no backup button, so copy `./homeglow/data` and `./homeglow/uploads` first. From 1.10 on, **Download backup** does it for you.

**Upgrading** is still a pull of the new images:
```bash
docker compose pull && docker compose up -d
```

- **Reef or Starship:**
  - A display using one of them shows Classic after the upgrade.
  - Install the theme again from **Admin → Look → Themes → Get themes**.
- **Routines plugin:** it's replaced by the built-in Routines automatically, on the same chores. Each display's plugin spot becomes the Chores widget.
- **Notifications:** browser notifications moved from Displays → Devices to **System → Notifications**. Devices that had them on keep them.
- **Proxmox installs:** the update command now sets `.env` to root-only too:
  ```bash
  pct exec <CTID> -- sh -c 'cd /opt/homeglow && chmod 600 .env && docker compose pull && docker compose up -d'
  ```
- **Photos:** SVG files are no longer accepted as photos or profile pictures.
- **The plugins repository is reorganizing.** Plugins are moving into folders, one per category, after this release. 1.10 reads the new layout; older versions will see a notice asking them to update. Installed plugins keep working either way.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.9.1 Changelog

## 🎉 Recent Updates

A one-fix patch release for Google Calendar users.

---

## Fixes

- **Google all-day events no longer appear a day early (#209, #212).** West of
  UTC (the Americas, for example), an all-day event from Google Calendar showed
  up on the previous day: in the calendar, on the screensaver agenda, and in
  the event editor. Editing one even saved it back to Google a day early.
  Google all-day events are now stored the same way as ICS, CalDAV and Apple
  ones, so they land on their own date everywhere. Reported by **@Leesam**;
  thanks to **@mrramam** (#159) and **@cosmosified** (#152) for the earlier
  work on this.

---

## 📝 Notes

**Upgrading is nothing more than pulling the new images.** Google all-day
events correct themselves on the next calendar sync after upgrading, within
15 minutes. Nothing else needs doing.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.9 Changelog

## 🎉 Recent Updates

A release about the wall display. Each display can now decide which "parent"
controls it offers, and remember the admin PIN; the photo screensaver gains a
calendar and weather overlay plus collage and ambient layouts; the household
time zone moves into the Admin Panel and follows the host by default; and a
long-standing bug that broke chore days east of UTC is fixed. Around that, a
run of layout fixes, quieter logs, and a Proxmox installer that walks you
through setup.

---

## New Features

### Control Limits: each display decides what it offers (#166, #181)
- **Admin → Security → Controls on Displays.** Per display, choose which
  "parent" controls appear: adding chores, transfer, snooze, prize approval,
  quick-spend, and the calendar, photo and weather settings. A preset like
  **Wall display** hides them all at once.
- A hidden control is simply not rendered, so a kitchen screen no longer offers
  them to anyone walking past.
- This controls visibility, not access, and the UI says so. It ships inert:
  nothing changes until a household configures it. — **@mrramam**

### Remember the admin PIN on a device (#160)
- An opt-in **"Remember PIN on this device"** checkbox. A remembered display
  behaves as if no PIN were set, so a parent's own screen stops asking.
- It's stored server-side, so it can be revoked from another device, and one
  switch forgets every remembered device at once. — **@mrramam**

### The household time zone, in the Admin Panel (#193, #195)
- **Admin → Interface → Time Zone** shows the zone the server runs in and where
  it came from. You can change it without editing `.env` or recreating the
  container, and it offers this device's own zone when that differs.
- Displays that are left running pick up the change within 15 minutes.
- `TZ` is now optional. Unset, HomeGlow follows the host's time zone instead of
  defaulting to New York. See the upgrade notes below.

### Photo screensaver: calendar, weather, collage and ambient (#190, #192)
- **On-screen overlay:** today's agenda (1 to 7 days) and the current weather
  can be drawn over the slideshow in a quiet corner overlay. Both are off by
  default.
- **Photo layout:** choose **Fit** (as before), **Ambient** (a blurred copy of
  the photo fills the bars), or **Collage** (several photos tiled across the
  screen). The collage matches each photo to a space of its own shape, so
  portraits aren't cropped into wide tiles, and it swaps one photo per interval
  with a crossfade.

### Deep links into the Admin Panel (#202)
- The Admin Panel's tab is reflected in the address, such as
  `#/admin/chores/history`, so a refresh or a bookmark returns to the same
  place. The admin PIN still applies however the panel is opened.
  — **@adamecker**

### Chores
- **Chore history shows when each entry was actually logged (#169)**, next to
  the day it counts for. — **@mrramam**
- **The chore admin tables sort by any column (#183).** — **@mrramam**

### Proxmox installer: guided setup (#196, #197)
- The LXC installer now uses the same blue dialogs as the community-scripts
  installers:
  - **Recommended** settings, or an **Advanced** wizard with Back on every
    step.
  - Storage pools and network bridges are picked from lists read from the
    host, so a ZFS install no longer fails on a missing `local-lvm`.
  - Static IP and VLAN options.
  - It offers to clean up a container if the install fails.
- It also stops the locale warnings during install, and shows a HomeGlow banner
  in the logo's colors.

### Logs you can turn down (#178)
- New `LOG_LEVEL` (default `warn`) and `LOG_FORMAT` (`pretty` or `json`)
  settings.
- SQL statements are no longer printed on every query. They had filled the
  journal and echoed calendar titles into it. — **@mrramam**

---

## For plugin authors

- **Plugins receive the household's theme and colors (#182).** The dashboard
  posts them into each plugin frame on load and on every change. The SDK
  applies them as CSS variables and exposes `HomeGlow.theme` and
  `HomeGlow.onTheme()`. Transparency now shows through. — **@mrramam**
- **`/index.css` is the real stylesheet (#175).** In container installs,
  plugins used to get a substitute with different variable names. Use
  `--text`, not `--text-color`. — **@mrramam**
- **`hideableControls` (#166):** declare controls a display may hide, and the
  Admin Panel makes them per-display switches.
- **`GET /api/settings?keys=…` (#172)** reads settings without a POST.
  `POST /api/settings/search` remains supported. — **@mrramam**

## Plugins

From the [HomeGlowPlugins](https://github.com/jherforth/HomeGlowPlugins) repository:
- **New:**
  - **Weather Glance**: current conditions with a tap-for-details view and the
    full forecast. Design by **@adamecker**.
  - **Nightscout CGM** — **@adamecker**
- **Restyled:** DateClock and SunriseSunset, with their settings in the Admin
  Panel. — **@adamecker**
- **Polls and Countdown** keep their data on the server, shared by every
  display. — **@mrramam**
- **Control Limits support:** TastyTiles, Countdown, Polls and Routines can hide
  their management controls per display. — **@mrramam**
- **Theme colors:** Polls, Countdown, TastyTiles and Chore Metrics follow the
  theme colors. — **@mrramam**

---

## Fixes & Community Contributions

- **Chore days east of UTC (#195).** In time zones ahead of UTC (Europe, Asia,
  Australia), daily chores were treated as due the day before. Finishing the day
  never paid the daily bonus, missed chores weren't logged, and sticky chores
  were never created. Fixed, with tests across seven time zones. Thanks to
  **@mrramam** for spotting it.
- **Widget layouts:**
  - Switching tabs no longer corrupts and scrambles the next tab's saved layout
    (#176).
  - The resize buttons can no longer grow a widget over its neighbor (#177).
  - A newly enabled widget no longer lands on top of one with a saved position
    (#188).

  — **@mrramam**
- **Widgets stop writing back settings they just read (#171).** Every widget
  mount was a write, and a failed load could overwrite real settings with
  defaults. — **@mrramam**
- **Timestamps (#168).** Device "Last updated" times and chore history times are
  no longer shown hours off. — **@mrramam**
- **The PIN prompt can be cancelled (#167)** instead of trapping you until a
  reload. — **@mrramam**
- **Accent colors (#180).** Tints follow the picked accent color, and the
  undefined CSS variables are gone. — **@mrramam**
- **Weather (#204).** OpenWeatherMap now returns the full 5-day forecast for
  plugins such as Weather Glance. The core weather widget stays at three days.
  — **@adamecker**
- **Immich (#189).** The connection test says what actually went wrong instead
  of a bare 400.
- **Plugins page (#165).** Cleaned up, with previews that open full size.

---

## Summary

A release for the screen on the wall: per-display control limits and a PIN that
can be remembered, a screensaver that shows your day over your photos and fills
the screen, and a time zone you can set from the Admin Panel. Chore days work
east of UTC, layouts stop rearranging themselves, the logs go quiet, and
Proxmox users get a guided installer.

---

## 📝 Notes

**Upgrading is nothing more than pulling the new images.**

- **Time zone.**
  - If your install never set `TZ`, it has been running on New York time. That
    zone is kept, saved as your chosen zone, so nothing moves. Change it any
    time in **Admin → Interface → Time Zone**.
  - Installs that set `TZ` keep following it.
  - To have new installs follow the host's zone, the updated
    `docker-compose.yml` mounts `/etc/localtime` read-only. Your existing
    compose file keeps working without it.
- **Logging.** Logs are quieter by default (`LOG_LEVEL=warn`). Set
  `LOG_LEVEL=info` to see startup lines and requests again.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.8 Changelog

## 🎉 Recent Updates

A hardening-and-reach release. The process-wide TLS switch is gone and stored
credentials no longer use a key published in this repository; the interface
speaks Spanish; weather can come from Home Assistant instead of a paid API key;
chores gain icons and a completion celebration; and plugins gain descriptions,
in-place previews, and a way to tell the dashboard they changed something.

---

## Security

### Certificate verification is no longer disabled process-wide (#139)
- The CORS proxy used to set `NODE_TLS_REJECT_UNAUTHORIZED=0` the first time it
  saw any `https://` URL. That turned off certificate verification for the
  **entire backend process** — including the Google OAuth token exchange, iCloud
  CalDAV, and every calendar and photo fetch — and never turned it back on.
- Verification is now decided per request from the target's address. Public
  hosts are **always** verified.
- **Self-hosted setups got better, not worse.** A LAN service with a self-signed
  certificate — Immich, Home Assistant, a NAS serving an ICS feed — previously
  worked only *after* something tripped that global switch, so it failed on a
  fresh boot and started working later. Private addresses (RFC1918, loopback,
  `.local`, `.lan`, `.internal`) now accept a self-signed certificate reliably,
  and it's logged when they do.
- Installs running entirely over plain HTTP, on a LAN or on localhost, are
  unaffected — no TLS is involved in those requests at all.

### Calendar and photo credentials no longer use a published key
- Apple app-specific passwords, CalDAV passwords, Immich API keys, and photo
  source passwords and refresh tokens were encrypted with a key **hardcoded in
  this repository** unless you set `ENCRYPTION_KEY`. Because the stock
  `docker-compose.yml` never passed that variable to the backend, setting it had
  no effect — so in practice every install was using the published key, and
  anyone with a copy of `tasks.db` could read those credentials.
- They now use the same auto-generated AES-256-GCM key as the Google and Home
  Assistant credentials. **Existing values are re-encrypted automatically on
  first start after upgrading. No action is required.**
- **You still don't need to configure an encryption key.** One is generated on
  first start and kept at `data/.encryption-key` inside the mounted volume, so
  it survives restarts and upgrades. Worth including `homeglow/data` in your
  backups — losing it means re-entering stored credentials.
- `ENCRYPTION_KEY` now actually works if you do want to supply your own, and is
  written to the key file the first time it's seen, so removing it later no
  longer strands your data.

### `@fastify/static` upgraded to close two CVEs (#136)
- The backend's static-file plugin moves 9.1.3 → 10.1.3, fixing
  **CVE-2026-15074** — a route-guard bypass via non-leading `../` and `%2E%2E`
  path segments — and CVE-2026-7120. There is no 9.x backport; the whole 9.x
  line is affected, so the major bump was the only route to a patched version.
- v10 hands `setHeaders` a Fastify reply rather than the raw Node response, so
  both `/Uploads/` registrations moved to `reply.header`. Without that the first
  static request throws and takes the backend down — the defect that sent an
  earlier attempt at this upgrade back.
- Contributed by **@anupamme**.

## New Features

### Chore Icons (#141)
- A chore can now carry an **emoji**, picked from a grouped bank (bedroom,
  bathroom, cleaning, kitchen, living areas, pets, outdoors, school) when you
  create or edit it. Especially useful for kids who aren't reading yet.
- **It costs no space on the dashboard.** The icon takes the place of the
  checkmark while the chore is pending and flips back to the usual undo arrow
  once it's done — so the per-user column, which is only 180–250px wide, doesn't
  give up any room for the chore title. Chores without an icon look exactly as
  they do today.
- Emoji rather than an icon font: it covers the whole requested set (toothbrush,
  broom, rake, litter box, snow shovel…), renders in colour, and adds nothing to
  the bundle. Two have no Unicode equivalent and use the nearest sensible stand-in
  — a cyclone for the vacuum and a chair for the table.
- The icon belongs to the chore, so every schedule of it shows the same picture,
  and it appears beside the title in Admin Panel → Chores → Schedules.

### Chore Completion Celebration (#140)
- Finishing your **last chore of the day** now sets off confetti and a chime on
  every display, not just the one it was tapped on.
- The confetti **pops up from the bottom of the screen**, using the same popcorn
  physics as the vacation screensaver. It's wordless and names nobody — the
  panel turning green and the clam total already say who and what — and it draws
  no backdrop, so the dashboard stays visible and usable while it plays.
- It works even if the event stream doesn't reach a display. The screen that
  completed the chore reacts to its own state rather than waiting for a server
  push; the push is what lets *other* screens in the house join in.
- Fires once per person per day, at the same moment the daily bonus is earned —
  whether the last chore was completed, handed over by a parent, or snoozed out
  of today. Undoing it and redoing it celebrates again, because the bonus is
  genuinely re-earned.
- **Toggle in Admin Panel → Chores → Settings**, on by default. Turning it off is
  a display preference: plugins still receive the underlying event.
- Respects `prefers-reduced-motion` — the message stays, the flying pieces don't.
- Plugin authors get a new catalog event, `chore.allCompleted`
  (`{ userId, username, date, reward }`).

### Home Assistant as a Weather Source (#57)
- **Home Assistant can now supply the weather**, so households already running it
  no longer need an OpenWeatherMap API key. Pick the source in Admin Panel →
  Connections, point HomeGlow at your instance, and choose a `weather.*` entity
  (Test Connection populates a picker).
- **Weather is now fetched server-side.** Credentials never reach a browser, and
  one upstream call is cached for the whole house instead of every tab on every
  display fetching its own — noticeably kinder to the OpenWeatherMap free tier.
- **Secrets are redacted from the settings API.** `GET /api/settings` is
  unauthenticated and previously handed out the OpenWeatherMap key (and Google's
  stored client secret) to every browser and plugin iframe. Those are now
  filtered server-side and edited write-only; saving a form with the field left
  blank keeps the stored value rather than wiping it.
- **Auto dark mode no longer needs a weather provider.** Sunrise and sunset are
  computed from your coordinates, so the theme switches on schedule with Home
  Assistant, with OpenWeatherMap, or with nothing configured at all. Polar day
  and night are handled.
- Where Home Assistant carries less than OpenWeatherMap the widget hides those
  sections rather than showing blanks — air quality above all, which Home
  Assistant has no equivalent for. The
  [feature reference](docs/reference/features.md#weather) documents exactly what
  each source provides.

### Weather fixes along the way
- **Forecast day names and chart times now follow the display language.** They
  were hardcoded to US English, so a Spanish dashboard still read "Wed / Thu /
  Fri". Several weather strings the translation pass had missed ("Feels like",
  "3-Day Forecast", "Humidity", "Wind") are translated too.
- **Wind speed is labelled correctly in metric.** It read "mph" regardless of the
  selected unit, while the underlying value was in m/s.

### Spanish, and the groundwork for any language (#137, #138)
- The whole interface is translated — dashboard widgets, the screensaver, and
  every tab of the Admin Panel. **Spanish ships with 1.8**, and the display
  language is chosen per device.
- Dates and times now go through `Intl` rather than moment locales, so weekday
  and month names follow the chosen language everywhere they appear.
- A `check:i18n` script runs in CI and enforces key parity between locales, so a
  missing translation fails the build instead of showing a raw key on the wall.
- `react-big-calendar` was imported but never rendered — the calendar widget
  draws its own views — so it is gone. **The calendar chunk fell 237 KB to
  110 KB, a 54% reduction.**

### Plugins describe themselves, and can be previewed (#147)
- A plugin manifest can carry a **description**, shown on its card in the Admin
  Panel and in the GitHub browse list, so you can tell what a plugin does before
  installing it.
- Installed plugins can be **previewed in place**, rendered live in the panel on
  demand rather than always — these are real plugins making real API calls, and
  a list of live iframes would run all of them at once.
- Preview images live in a sibling file in the plugin repository rather than in
  the manifest, deliberately: `/api/widgets` returns manifests in full and every
  dashboard fetches it at boot, where an embedded image took that payload from
  284 bytes to 55 KB.

### Users appear in the order you choose (#134)
- Users had no order of their own and rendered in insertion order. Migration 23
  adds `users.sort_order`, backfilled from `id`, so existing households keep
  exactly the order they see today.
- Because no client component sorts users, that single `ORDER BY` carries the
  chosen order everywhere at once: dashboard chore columns, chore-assignment
  dropdowns, and the transfer and prize-split pickers.
- Tab reordering now works on touch screens too. It relied on HTML5 drag events,
  which never fire on a phone or a wall tablet — the devices most likely to be
  in hand.

### Calendar: a Today control, and an idle return (#144)
- A **Today** control returns the calendar to the current period, and the view
  goes back there on its own after a spell of inactivity — so a wall display
  someone paged forward isn't still showing next month in the morning.
- Contributed by **@mrramam**.

### Chores: show or hide people per display (#145)
- Each display chooses which family members its chore widget shows, stored per
  device. A kitchen screen can show everyone while a child's tab shows only
  them, from one install.
- Contributed by **@mrramam**.

---

## For plugin authors

### Plugins can tell the host they changed core data (#148)
- A plugin that writes core data through the API — a checklist completing a
  chore, say — can now say so, and widgets showing that data refetch
  immediately instead of waiting out their own refresh timer, which is off by
  default and five minutes at its shortest.
- One `postMessage` to the parent window. The host accepts it only from that
  plugin's own iframe and rebroadcasts it to whichever widgets listen; the
  scopes a plugin may claim are a closed set, so a typo is inert rather than
  waking every refetch in the app. It is a hint, not a write — the host only
  refetches, granting nothing the plugin couldn't already do by calling the API.
- Deliberately **not** routed through the plugin event stream. That stream is
  SSE and does not reach the browser on every deployment; two frames on one page
  need no network at all. The tradeoff is that it refreshes the display it came
  from, not every display in the house.
- The Admin Panel's plugin preview now carries the device name (#149), so a
  plugin that saves a device-scoped setting works in the preview exactly as it
  does on the dashboard. It previously failed there with a 400 while working
  fine on a real tab.

---

## Fixes & Community Contributions

- **Google per-event colours survive a sync (#133).** Google returns `colorId`
  on individually recoloured events, but only three fields per item were kept,
  so every event rendered in its calendar's colour. Sync now resolves `colorId`
  to a hex through the `/colors` endpoint (cached 24h) and every view prefers it,
  falling back to the calendar colour. No schema migration. — **@Leesam**
- **Subscribed iCloud calendars now return their events (#146).** A subscribed
  iCloud calendar is a pointer, not an event container: a calendar-query REPORT
  against one succeeds but returns nothing, so sync reported success with zero
  events while Calendar.app showed them fine. Those calendars are now read from
  their source feed. — **@cosmosified**
- **Google Photos gains the Photos Picker flow (#142).** A picker session opens
  Google's hosted picker, polls until you finish, and lists what was picked with
  per-item delete — plus clear guidance when no Google account is connected or
  the connection lacks the needed scope. — **@mrramam**
- **Device names are validated on rename (#143)**, so a name the API rejects can
  no longer strand a display's profile. — **@mrramam**
- CI now runs on pull requests, so contributions from forks are tested before
  they are merged.

---

## Summary

A release about trust and reach: TLS verification is scoped per request instead
of switched off globally, stored credentials move off a published key and
re-encrypt themselves on first start, and a static-file CVE is closed. Around
that, the interface learns Spanish, weather can come from Home Assistant,
chores get icons and a celebration worth finishing the day for, and the plugin
platform grows descriptions, previews, and a way back to the dashboard.

---

## 📝 Notes

**Upgrading is nothing more than pulling the new images.** Credentials stored
before this release are re-encrypted automatically on first start, and no
encryption key needs configuring — one is generated on first run and kept at
`data/.encryption-key` inside the mounted volume. Include `homeglow/data` in
your backups: losing that file means re-entering stored third-party credentials.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.7 Changelog

## 🎉 Recent Updates

The biggest release yet: a full plugin platform with its own API, storage, and
event stream; a real spending mechanism for the clam economy (prize store,
request queue, splitting, celebrations); a complete mobile experience;
vacation mode; metrics-ready chore history; and a bank of built-in avatars.

---

## New Features

### Plugin Platform (#105)
- Custom widgets grow into **manifest-based plugins**: an embedded manifest
  declares an id, settings, and event subscriptions while plain HTML widgets
  keep working unchanged.
- New **Plugin API v1** (`/api/plugin/v1`): namespaced **persistent storage**
  (survives app upgrades — plugins now live in the database, not on disk),
  **declared settings** (household- or device-scoped, validated against the
  manifest), and a **live event stream** (SSE) covering clams, chores, and
  prizes.
- **Server-side reactions**: a plugin can declare clam side-effects (e.g. a
  savings siphon) that run even when its widget isn't on screen.
- A tiny **plugin SDK** (`/plugin-sdk/v1.js`), a new
  [Plugin Development guide](docs/guides/plugin-development.md) with a curated
  API reference, and demo-mode support so plugins can be tried on the demo.
- The **Chore Metrics** plugin (issue #72) is the first enhanced-plugin
  showcase — stat tiles, streaks, activity heatmap, top chores, and
  earned-vs-spent, published via
  [HomeGlowPlugins](https://github.com/jherforth/HomeGlowPlugins).

### The Prize Store: a real spending mechanism
- `Prize Management` definitions can now be **stocked into a store** kids
  browse right on the dashboard (🛍️ button on the chore widget).
- **Request queue**: a kid requests a prize; a parent approves or declines on
  the spot (PIN-gated when a PIN is set). Approval deducts clams as a named
  ledger entry and fires a **full-screen confetti celebration + chime** on
  every display.
- **Repeatable prizes** (🔁 toggle): approval returns the offer to the shelf
  instead of consuming it — perfect for "movie night".
- **Cost splitting**: kids sharing a prize each pay an even
  `floor(cost / N)` share (the odd clam is silently discounted) and the
  celebration names everyone.
- **Avatar quick-spend**: tap a kid's profile picture to record off-store
  spending with an optional note — now with a **touch-friendly number pad**.
- Spending is **non-destructive**: reducing clams writes a negative `spent`
  ledger row instead of deleting earned history, so metrics never shrink.

### Full Mobile Experience (#118)
- The dashboard becomes a **single-column, touch-first layout** on phones:
  stacked widgets, mobile-friendly admin tables, no drag grid, and no
  screensaver (phones lock themselves).

### Vacation Mode (#121)
- A per-display toggle that mutes chore chimes and swaps the screensaver for a
  playful vacation animation, with a subtle 🏖️ badge while active.
- **Optional date range** with automatic activation and expiry.
- **Metrics-aware**: while active, the nightly job skips missed-chore logging
  and the Chore Metrics plugin bridges streaks across vacation days.

### Metrics-Ready Chore History (#72)
- Every history row now carries a **kind** (completion, daily bonus, transfer
  bonus, adjustment, missed, spent), the nightly job **logs missed chores**,
  and a long-standing bonus-revoke bug tied to reward-setting changes is
  fixed.

### Default Avatar Bank (#132)
- Pick a profile picture from **29 built-in flat avatars** instead of
  uploading: mom, dad, girl, and boy in **five skin tones each**, plus cat,
  dog, fish, alpaca, chicken, dino, robot, unicorn, and frog.
- Choose from the Admin Panel's user rows or the add-user form; the demo
  family wears them out of the box.

### Calendar Improvements
- **Cross-calendar dedupe pie dot** (#125): an event synced from several
  calendars shows a pie-colored bullet naming each source.
- **Start calendar with current week** (#127): the month view can anchor to
  the current week and show a configurable 1–8 weeks.
- **Big performance fix** (#130): the calendar widget now always requests a
  date range, so the server no longer serializes its entire multi-year cache
  on every load.

---

## Fixes & Community Contributions
- Grid layout configuration corrected (#128).
- Vacation screensaver composition stops promptly when dismissed (#129).
- Color picker no longer clipped inside widget cells (#131).
- Calendar events endpoint stall fixed (#130).

---

## Summary
A platform release: plugins become first-class citizens with storage,
settings, events, and reactions; the clam economy gets a real store with
requests, splitting, and celebrations; and the whole app works beautifully on
phones — plus vacation mode, richer metrics, calendar polish, and built-in
avatars.

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.6.2 Changelog

## 🎉 Recent Updates

A chores-focused release: reassigning and snoozing chores moves to a long-press
context menu right on the dashboard card, with new admin controls to gate that
per chore. Demo mode also grows a weather widget and real multi-calendar sync.

---

## New Features

### Chore Long-Press Menu: Transfer & Snooze (#122)
- The dashboard reassign button is replaced by a **long-press (or right-click)
  context menu** on each chore card, freeing up space on the card itself and
  matching how the swap felt clunky before.
- **Transfer** a chore to someone else, choosing whether the mover keeps credit
  for today (a "transfer bonus" that pays out when the new assignee completes
  it) or the chore simply moves with no bonus.
- **Snooze** a chore for a day or a week — snoozed chores are hidden from the
  dashboard and excluded from the daily-completion bonus until they resurface.
- New **Chore Settings** sub-tab in the Admin Panel (alongside Chores and
  History) holds the reward configuration, plus new **Transferable** and
  **Can snooze** toggles on each schedule so specific chores can opt out of
  dashboard reassignment or snoozing entirely — useful behind a PIN-gated
  admin panel.
- Fixed the due-time sound label overlapping its "(none)" placeholder text.

### Demo Mode: Weather Widget & Live Multi-Calendar Sync
- The demo now seeds a **weather widget** with a static real-conditions
  snapshot of Chili, NY (current temp, 3-day outlook, hourly chart, air
  quality) served from `GET /api/demo/weather`, since the demo has no
  OpenWeatherMap API key.
- Calendar sync now runs for real in demo mode against **four curated public
  feeds** — US Federal Holidays, the Arizona Diamondbacks schedule, and two
  overlapping Town of Chili feeds — giving visitors a live look at
  cross-calendar event deduplication. Visitor-supplied calendar URLs remain
  blocked entirely (SSRF guard); only the seeded feeds are ever fetched.
- See the updated [Demo Mode guide](docs/guides/demo-mode.md) for the full
  breakdown of what's seeded and how sync behaves.

---

## Summary
A chore-workflow rework (long-press transfer/snooze menu, per-chore admin
gates) plus a richer, more alive demo mode (live weather and multi-calendar
sync).

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.6.1 Changelog

## 🎉 Recent Updates

A small follow-up to v1.6 that polishes calendar deduplication and rounds out the
demo experience with proper documentation and a richer sample set.

## New Features

### Calendar Deduplication On by Default (#123)
Merging the same event across multiple calendars is now **enabled by default** —
the feature proved reliable in v1.6, so new and existing installs get cleaner
calendars out of the box. You can still turn it off anytime in the calendar
widget settings; anyone who had explicitly disabled it keeps their choice.

### Demo Mode Documentation & Richer Sample Data (#124)
- A dedicated [Demo Mode guide](docs/guides/demo-mode.md) (plus a wiki page)
  explains what demo mode does, what it seeds, and how to run your own.
- The demo sample set is more robust: a third family member and a wider mix of
  chores — including everyday routines with **no clam value** (make your bed,
  brush teeth) alongside the reward chores — to show that clams are optional
  per chore.

---

## Summary
A polish release: calendar dedup defaults on, and demo mode is now documented and
seeded with a more illustrative sample household.

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.6 Changelog

## 🎉 Recent Updates

This release focuses on reliability and data efficiency: widgets now refresh on a predictable timestamp-based schedule instead of stacking multiple uncoordinated timers, and pause entirely when nobody can see them. It also brings Apple iCloud calendar support, a richer chores/due-date system, and a demo mode for trying HomeGlow without committing real data.

---

## New Features

### Data Churn Reduction & Refresh Consolidation (#75)
Widgets previously ran their own `setInterval` refresh timer *and* were force-remounted by the countdown ring on the same cadence — meaning every visible widget refetched twice as often as configured, tearing down UI state (open dialogs, scroll position) each time. Refresh is now driven by a single timestamp-based scheduler per widget that refetches in place. Widgets also pause entirely — no ticking, no fetches — while the tab is backgrounded or the photos-mode screensaver is covering the dashboard, and catch up with exactly one refresh when the screen becomes active again. The scheduler is also built to accept future "is anyone watching" signals, such as a Home Assistant presence sensor (#57).

### Calendar Event Deduping (#74)
Events that appear on multiple synced calendars (e.g. shared/subscribed calendars) are now deduplicated instead of showing duplicate entries.

### Apple iCloud Calendar Integration
Added CalDAV support for Apple iCloud calendars, including proper XML/CDATA parsing (fixing crashes on certain calendar feeds) and support for shared/subscribed iCloud calendars that were previously dropped from the listing.

### Chore Due Dates & Sound Chimes (#108)
Chore due-date and chore-schedule tracking were consolidated into a single table, enabling due-time offsets for recurring chores and an optional sound chime that rings when a chore becomes due. Includes a new modal for editing clam values directly (#111) and chore swap improvements.

### Configurable Photo Widget Sizing
The Photos widget now supports an "Auto (fit widget)" sizing mode, set as the new default, alongside the existing fixed-size options.

### Demo Mode
A new opt-in `DEMO_MODE` flag seeds each new device with sample chores and calendar data automatically, and resets on a timer — useful for public demos and trying HomeGlow before committing real data.

### In-App Version Display (#94)
The admin panel now shows the running frontend/backend version, sourced from the Docker build metadata.

### Docker & Platform Improvements
- **arm64 frontend support** (#104): the frontend image now builds for `linux/arm64` alongside `linux/amd64`, matching the backend.
- Image build optimization and dependency hardening in response to `npm audit` findings (#62).
- Proxmox helper script support and documentation for running HomeGlow outside Docker.

### Mobile-Friendly Admin Panel — Phase 1 (#99)
Groundwork and phase-1 implementation for a mobile-responsive admin panel, gated behind device detection. Phase 2 (mobile-friendly main dashboard) is planned as a follow-up.

## 🐛 Bug Fixes

- Immich v3 compatibility: album assets are now fetched via the search/metadata endpoint.
- Widget resize consolidated into a single function with an existence check, preventing errors when resizing a widget that's no longer present in the DOM.
- Various dedup/refactor passes (AdminPanel page routing, Google API fetch helpers, `normalizeWidgetSettings`, calendar multi-day-span detection, prizes endpoint handlers) reducing duplicated logic without changing behavior.

## 📄 Licensing

HomeGlow's license changed from MIT to AGPL v3.0.

---

## Summary
This release trades ad hoc, overlapping refresh timers for a single predictable scheduler that respects screen activity, adds Apple iCloud calendar support and a more capable chores/due-date system, and rounds out platform support with arm64 images and a demo mode.

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.5 Changelog

## 🎉 Recent Updates

This release reworks tab navigation around a new dock-style UI, adds two-way Google Calendar sync and Google/HomeGlow Photos integration, and introduces the project's first automated test suite.

---

## New Features

### New Dock-Style TabBar
Replaced the previous tab bar with a dock-style UI, and made tabs the default navigation model for organizing widgets (#79), including a device widget settings rework (#98) to support per-tab configuration cleanly.

### Calendar Improvements
- **2-Week View** (#90) and a **default calendar view setting** (#96) — choose month, week, or 2-week as your starting view.
- **Non-US location support in the weather widget** (#80) via geocoding, instead of requiring a US ZIP code.

### Day/Night Auto Theme Mode (#60)
The interface can automatically switch between light and dark themes based on time of day / location.

### Google Calendar 2-Way Sync
Events created or edited in HomeGlow can now sync back to Google Calendar, not just pull from it.

### Google Photos & HomeGlow Photos
Added Google Photos Picker integration for the Photos widget, plus a dedicated HomeGlow Photos upload page for hosting your own images without a third-party service.

### Chore Scheduling: "Once Completed" (#82)
Chores can now be scheduled to recur only after they've been marked completed, rather than strictly on a calendar cadence.

### First Automated Test Suite (#93)
Added the project's first tests, plus lazy-loaded widget bundles and package upgrades to improve initial load performance.

## 🐛 Bug Fixes

- Calendar feeds that previously crashed the widget on certain `.ics` files now parse correctly (#92).
- Weather widget no longer bleeds cached data across inactive tabs.
- Settings values now serialize to JSON correctly instead of silently corrupting on save.
- Grid layout no longer renders offset to the right on load (#88).
- Plugin widgets can be moved and resized again (#89).
- Newly created users now immediately appear as assignable when adding a chore (#85).
- Calendar text color no longer becomes unreadable against light custom backgrounds (#91).
- Input forms now save correctly when submitted via Enter.

---

## Summary
This release centers on navigation (dock-style tabs, tabs-by-default) and calendar/photo integrations (Google 2-way sync, Google Photos, HomeGlow Photos), backed by the project's first test suite.

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.4 Changelog

## 🎉 Recent Updates

This release overhauls tab and device management — tabs can now be created and managed dynamically, with widget layouts and settings persisted per device — alongside weather widget improvements and a new calendar view.

---

## New Features

### Dynamic Tab & Device Management
Tabs can now be created, renamed, and managed directly from the UI, with widget assignments and layouts saved per tab. Device-scoped settings replace the previous single-device model, backed by new database migrations for a smoother upgrade path.

### Calendar View (#73)
Added a dedicated calendar month/week view for browsing events beyond the widget's compact display.

### Weather Widget Settings (#76, #77)
Added a Celsius/Fahrenheit toggle and dedicated weather widget settings panel.

### Get Settings by Key (#37)
New API endpoint for fetching individual settings by key, used throughout the admin panel.

## 🐛 Bug Fixes

- Widget drag/resize controls no longer get stuck ("fail to release properly").
- Widgets now correctly use local (in-memory) settings when switching tabs instead of re-fetching stale data.
- Widget positions now save against the correct tab ID instead of leaking across tabs.
- Fixed a bug where completing a bonus chore could also mark an unrelated regular chore complete (#53).
- Docker CI workflow reliability fixes for image builds.

---

## Summary
This release focused on making tabs and devices first-class, dynamically managed concepts, while polishing the weather widget and calendar with a dedicated view and unit toggle.

---

## 📝 Notes

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.

---

# HomeGlow v 1.3 Changelog

## 🎉 Recent Updates

Welcome to the latest improvements for HomeGlow! We've been hard at work enhancing your smart home display experience with exciting new features and critical bug fixes.

---

## New Features

### Chores System Overhaul
The chores system has been completely redesigned with a new three-table architecture (chores, chore_schedules, and chore_history) enabling flexible recurring chore scheduling with cron expressions. Users can now have different chore schedules and track completion history for better accountability.

**Related Issues:** #30, #32, #34

### Admin Panel Security
- **PIN Lock Protection** (#29): The admin panel can now be secured with an optional PIN code via environment variable
- **Keyboard PIN Input** (#35): In addition to the on-screen PIN pad, you can now type your PIN directly using your keyboard for faster access

### Chore History Tracking (#39)
A new chore history view in the admin panel displays completed chores from the past 7 days, showing username, chore title, date, and clam value earned. Each entry can be individually deleted for administrative corrections.

### Sticky/Recurring Chores (#38)
Added support for chores that persist until completion (like "Change HVAC filter every 3 months"). These chores will remain visible across multiple days until manually marked as complete, with robust date tracking.

### Bonus Chore Improvements
- **Bonus Chore Expiration** (#33): Bonus chores now properly expire and revert to unassigned status after a set period
- **Single Bonus Chore Limit** (#40): Ensures only one uncompleted bonus chore can be assigned to a user at a time

### Database Optimization
- **Remove Clam Total Field** (#36): Migrated user clam tracking from a denormalized field to the chore_history table with automatic migration for existing balances
- **Prune Old Chores** (#41): Automated daily pruning removes chores with no schedules and completed one-time chores. Manual trigger endpoint available via API.

### Daily Chore Completion Logic (#34)
Completing all daily chores now properly awards bonus clams. The system tracks whether chores are "Regular" (daily tasks) or "Adjustment" (admin allocations) with appropriate database entries.

## 🐛 Bug Fixes

### Calendar Event Improvements
- **Multi-Day Events** (#44): Events spanning multiple days now display correctly across all days, not just the first day
- **All Day Events** (#31): All-day events are now properly marked and distinguished from timed events on the calendar

### Scheduler Timezone Support (#43)
Fixed the node-cron scheduler to respect local timezone via TZ environment variable instead of always running at UTC. Supports Docker timezone passthrough (e.g., `TZ=America/Denver`).

### Regular Chore Daily Bonus Bug (#42)
Fixed issue where one-time regular chores (0 clam value) weren't properly triggering the daily completion bonus.

### Docker CORS Configuration (#22)
Resolved CORS errors that prevented API calls in Docker deployments when using docker-compose with custom network configurations.

---

## Summary
This release focused on improving the chores system with flexible scheduling, better security controls, and more reliable daily task tracking. The new architecture provides better data organization and performance while maintaining all existing functionality.

---

## 📝 Notes

This update includes significant improvements to the chore system and calendar functionality. We recommend upgrading to ensure you get all the latest features and critical bug fixes.

For questions or issues, please visit our [GitHub Issues](https://github.com/jherforth/HomeGlow/issues) page.
