# Start Here: Your First HomeGlow

*A plain-English setup guide for people who just want a family calendar on the
wall — no technical background assumed.*

![HomeGlow on a kitchen wall display](images/hero.jpg)

HomeGlow is a free, open-source family dashboard: calendar, chores with
rewards, meal planning, photos, weather, and lists, on a screen in your home.
There is no subscription and no account to create. The features other
displays charge monthly for — chore stars and prizes, meal planning, photo
slideshows — are simply included.

The trade-off is honest and simple: instead of buying a finished device,
**you supply the hardware**. HomeGlow runs on a small computer in your home
(the "brain"), and you view it in a web browser on a tablet, an old monitor,
a TV, or your phone (the "screen"). One computer can be both.

![How HomeGlow works: a small computer sending to screens over home Wi-Fi, or one all-in-one touchscreen](images/how-it-works.svg)

**How long it takes:** about 30–45 minutes if your computer already has
Linux or Raspberry Pi OS installed — or closer to 1–2 hours if you're setting
up a brand-new Raspberry Pi or old laptop from scratch. You can pause between
any of the numbered parts. Installing HomeGlow itself won't disturb anything
else on your computer, and you can remove it just as easily. (If you're
repurposing an old laptop by installing Linux fresh, back up any old files on
it first.)

> **Just want to look first?** Open the live demo at
> [demo.homeglow.dev](https://demo.homeglow.dev). It is a sample household
> you can tap around in — try checking off a chore. Nothing you do there is
> saved. Two minutes in the demo will tell you if HomeGlow is what you want.

*Unfamiliar with a word like "Docker" or "IP address"? There's a
[plain-English glossary](#words-you-might-run-into) at the bottom of this
page.*

---

## What you'll need

- [ ] **A computer that stays on** — a Raspberry Pi 4 or 5, an old laptop, a
      mini PC, or a home server you already have. It needs about 2 GB of
      memory and a connection to your home Wi-Fi or network cable.
- [ ] **A screen** — a tablet, touchscreen monitor, old monitor, or TV. It
      can be the same machine as the computer above, or a separate one.
- [ ] **Your home Wi-Fi** and a phone or laptop for setup.
- [ ] **About an hour**, give or take. A cup of coffee helps too.

**Total cost:** $0 if you already have an old laptop and tablet. Buying from
scratch, a Raspberry Pi 4 with power supply and SD card runs about $75–90,
plus whatever tablet or monitor you choose — and $0/year forever after.

**Not sure what to buy? Three popular setups:**

- **Free test drive ($0):** your current Windows or Mac laptop, just to try
  HomeGlow for a weekend before buying anything (Part 1, last row).
- **Classic wall tablet (~$80 + a tablet you own):** a Raspberry Pi 4 kit
  as the brain, and an iPad, Android tablet, or Fire tablet you already
  have as the screen.
- **Easiest all-in-one (~$150–250):** a used mini PC (a ~$100 Dell OptiPlex
  Micro is a favorite) plugged into a touchscreen monitor — one box, one
  screen, nothing separate to hide.

Optional, and only when you're ready: a Google or Apple account if you want
your existing calendars to show up (Part 5), and family photos.

---

## Part 1 — Pick your computer

HomeGlow is happiest on Linux, the free operating system that runs on
Raspberry Pis and most home servers. Pick whichever row sounds like you:

| If you have… | Use it like this |
|---|---|
| **A Raspberry Pi 4 or 5** | The classic choice. Download the free [Raspberry Pi Imager](https://www.raspberrypi.com/software/), pick **Raspberry Pi OS (64-bit)**, and follow its prompts. Then continue to Part 2. |
| **An old laptop or mini PC** | Install [Ubuntu Desktop](https://ubuntu.com/download/desktop) (free) — or check whether it already runs Linux. Back up old files first; installing Linux fresh erases the drive. Then Part 2. |
| **Only a Windows or Mac computer right now** | Great for a risk-free test drive: install [Docker Desktop](https://www.docker.com/products/docker-desktop/), then do Part 2, step 3 (in **PowerShell** on Windows, **Terminal** on a Mac). It stops when the computer sleeps, so once your family likes it, move it to a Raspberry Pi or old laptop that stays plugged in. |

Whatever you pick, it needs to **stay plugged in and awake**. HomeGlow itself
uses very little power; a Raspberry Pi costs a few dollars a year to run.

---

## Part 2 — Install HomeGlow

HomeGlow installs with **Docker**, a free tool that runs apps in tidy,
self-contained boxes so they don't interfere with anything else on the
computer. You don't need to understand Docker to use it — you'll copy and
paste a few commands, once.

1. **Open a terminal.** This is the text window where you type commands. On
   Raspberry Pi OS and Ubuntu, press **Ctrl+Alt+T**. A dark window with a
   blinking cursor appears — that's all it is.

2. **Install Docker** (skip this step if you already have it). Paste in
   most terminals is **Ctrl+Shift+V**, then press **Enter**. Run this first
   and wait for it to finish — it takes 2–3 minutes, and may ask for your
   computer's password partway through (nothing shows on screen while you
   type it, which is normal):

   ```bash
   curl -fsSL https://get.docker.com | sh
   ```

   Then run this one:

   ```bash
   sudo usermod -aG docker $USER
   ```

   When it finishes, **restart your computer** so the new permissions take
   effect, then open the terminal again.

3. **Install and start HomeGlow.** Paste these five lines and press
   **Enter**:

   ```bash
   mkdir homeglow
   cd homeglow
   curl -O https://raw.githubusercontent.com/jherforth/HomeGlow/main/docker-compose.yml
   echo "FRONTEND_PORT=3000" > .env
   docker compose up -d
   ```

   > **On Windows (PowerShell):** run the first three lines, then replace
   > the fourth with this one — PowerShell writes that file in a format
   > Docker can't read otherwise:
   > `Set-Content -Path .env -Value "FRONTEND_PORT=3000" -Encoding ascii`
   > Then run the last line.

   What just happened, in plain terms: you made a folder called `homeglow`,
   downloaded HomeGlow's recipe file, wrote one setting (the "door number"
   3000 that your browser will use), and started it.

4. **Wait a minute.** The first start downloads HomeGlow, which can take a
   few minutes on a Pi. Lines of text scrolling by are normal. When the
   prompt comes back and nothing is moving, it's running. It will also
   restart itself automatically after power outages and reboots.

<details>
<summary><strong>Already run Proxmox, Portainer, or a NAS?</strong> (click to expand)</summary>

- **Proxmox:** one command creates everything —
  `bash -c "$(curl -fsSL https://raw.githubusercontent.com/jherforth/HomeGlow/main/proxmox/install-homeglow.sh)"`.
  Details and update instructions are in
  [`proxmox/README.md`](../../proxmox/README.md).
- **Portainer:** create a stack from the same `docker-compose.yml` file,
  set `FRONTEND_PORT=3000`, and deploy.
- **NAS (Synology, TrueNAS, Unraid…):** if it can run Docker — most can —
  steps 2–3 above work as-is in its terminal or container manager.

</details>

---

## Part 3 — Open HomeGlow for the first time

HomeGlow is a web page served by your computer, so you open it in a browser
at an address like `http://192.168.1.100:3000`. The numbers are your
computer's address on your home network (its "IP address"), and `3000` is
the door number from Part 2.

**Find your address:**

- **Same computer as your screen?** Just open a browser on that computer
  and go to `http://localhost:3000`.
- **Separate tablet or phone?** On the HomeGlow computer, open a terminal
  and type `hostname -I`. Use the first address that starts with `192.168.`
  or `10.` — for example, `http://192.168.1.100:3000`.
- A Raspberry Pi often answers to a friendly name instead:
  `http://raspberrypi.local:3000`.

You should see HomeGlow with a **welcome card** and an otherwise empty
dashboard. **Empty is normal** — you choose what goes on it next, and it
takes about fifteen minutes.

> **Tip:** bookmark the address, or add it to the tablet's home screen, so
> nobody has to type numbers again. If the address ever stops working after
> a reboot, your router may have given the computer a new one. Most routers
> can "reserve" an address for a device so it never changes — if that sounds
> like a chore, ask in Discord (link at the bottom) and someone will walk
> you through your router's version of it.

---

## Part 4 — Your first fifteen minutes

![The HomeGlow dashboard: 1 is the dock logo that opens Settings, 2 is the calendar, 3 is daily chores](images/first-15-minutes.png)

*① Tap the HomeGlow logo in the dock to open Settings. ② Your calendar.
③ Chores kids check off by tapping.*

Everything is configured in the **Admin Panel**: tap the **HomeGlow logo**
in the dock at the bottom of the screen, then **Settings**. Changes save as
you go and apply immediately — there's no Save button to hunt for.

Do these in order; each takes a couple of minutes:

1. **Set an admin PIN** (**Security → Set Admin PIN**). Four to eight digits.
   This keeps kids and guests out of the settings on a shared screen.
2. **Check the time zone** (**System → Language & time**). It decides when
   "today" starts for chores and calendars. HomeGlow normally follows the
   computer's clock, so this is usually already right.
3. **Add your family** (**Family → Users**). One entry per person, each with
   their own color — this is what color-codes the calendar and chore charts.
4. **Turn on widgets** (**Dashboard → Widgets**). Start with **Calendar**,
   **Weather**, and **Chores**. In the Weather widget's settings, set your
   location and units — weather works out of the box, no account or key
   needed.
5. **Arrange the screen.** In the dock, choose **Move/Resize**, drag widgets
   where you want them, then tap **Save layout**. You can add more tabs
   (pages) later — one for the morning, one for chores, one for photos.

That's a working family display. Everything after this is optional polish,
in whatever order your family cares about.

---

## Part 5 — Connect your calendar (optional, but the point)

You have two ways to get events in. Start with the easy one; upgrade later
only if you want to edit events from the wall screen.

### Easiest: a calendar link (read-only, 5 minutes)

This shows your existing calendar in HomeGlow. Events you add in Google or
Apple Calendar appear automatically; you just can't create events from
HomeGlow itself. For most families, this is plenty.

- **Google Calendar:** on a computer, open
  [calendar.google.com](https://calendar.google.com) → gear icon →
  **Settings** → pick your calendar on the left → **Integrate calendar** →
  copy the **Secret address in iCal format**.
- **Apple Calendar:** in the Calendar app or iCloud.com, turn on **Public
  Calendar** for the calendar and copy its link. (Apple's name for this
  sounds scary, but it isn't listed anywhere — it just creates a private,
  hard-to-guess link.)

Then in HomeGlow: **Admin Panel → Dashboard → Widgets → Calendar → Add
Calendar**, paste the link, give it a name and color, and save. Repeat for
each family member's calendar, school calendars, sports schedules — anything
with a link.

> Treat that link like a password: anyone who has it can see the calendar.
> Don't post it publicly.

### Full Google connection (two-way, ~10 minutes, later if you want it)

If you want to add and edit Google events from the wall, and pull in Google
Photos, HomeGlow can connect to your Google account directly. It involves
creating a free Google "project" so Google knows it's *your* HomeGlow asking
— no subscription, and the guide is step-by-step:
[Google Integration](google-integration.md). Most people do this on a quiet
evening after the display is already up and loved, not during first setup.

---

## Part 6 — Chores, Stars, and prizes

This is the part other displays put behind a subscription. In HomeGlow,
it's included.

1. **Admin Panel → Family → Chores**: add a chore, pick who it's for, and
   which days it repeats. Morning routines, feeding the dog, homework —
   anything.
2. Kids tap their chore on the screen to check it off. Finishing the day's
   chores earns **Stars** (you can rename them and pick a different emoji).
3. **Admin Panel → Family → Prizes**: set what Stars buy — extra screen
   time, choosing Friday's movie, a dollar. Kids redeem right on the screen.

Meal planning and photo slideshows live in the widgets list too
(**Dashboard → Widgets**); turn them on whenever you're ready. Photos can
come from uploads or a Google Photos connection (Part 5).

---

## Part 7 — Put it on the wall

- **Make it full screen:** open HomeGlow's address in the tablet's browser,
  tap the browser menu → **Add to Home Screen**, then open it from that new
  icon. It behaves like an app, with no address bar. (On Android, the free
  Fully Kiosk Browser app hides the address bar automatically.)
- **Keep the screen awake:** in the tablet's display settings, set screen
  timeout / Auto-Lock to **Never**, and keep it plugged in.
- Each screen remembers its own layout. Set up the kitchen display one way
  and a bedroom tablet another — household things like family, chores, and
  calendars are shared automatically. In **Admin Panel → Displays** you can
  copy one screen's setup to another instead of redoing it.
- Worried about screen burn-in? HomeGlow has a screensaver and pixel-shift
  options in **Admin Panel → Displays**.

---

## You're all set when…

- [ ] The wall screen shows today's calendar and weather
- [ ] Everyone in the family has a color
- [ ] At least one chore can be checked off by tapping it
- [ ] The address is bookmarked or on the home screen
- [ ] You know the admin PIN (write it down somewhere safe)

Everything else — themes, more tabs, plugins, photo sources — is tinkering
for later, at your pace. The community
[How-To Guide](https://github.com/jherforth/HomeGlow/wiki/How-To-Guide)
covers each feature in depth.

---

## If something looks wrong

**The address won't load at all.**
Check the computer is on and awake, and that your phone/screen is on the
same home Wi-Fi. Then, on the computer, open a terminal and run
`cd ~/homeglow && docker compose ps` — both `homeglow-frontend` and
`homeglow-backend` should say they're running. If not,
`cd ~/homeglow && docker compose up -d` starts them.

**HomeGlow loads but the dashboard is empty.**
No widgets are placed yet. **Admin Panel → Dashboard → Widgets**, turn some
on (Part 4, step 4).

**The calendar is empty.**
Give a new calendar link a few minutes for its first sync. Check the link
was pasted whole, with no spaces. For Google, make sure you copied the
**Secret address in iCal format**, not the public one.

**Weather is blank.**
Set the location in the Weather widget's settings
(**Admin Panel → Dashboard → Widgets → Weather**).

**Can I install HomeGlow on my existing Skylight?**
No — Skylight devices are locked down and don't let you install other
software or open a normal web browser. You'll need a standard tablet,
monitor, or TV as the screen.

**I forgot the admin PIN.**
There's a reset procedure in the
[Deployment guide](deployment.md#resetting-a-forgotten-admin-pin).

**Still stuck?** Ask in the
[Discord community](https://discord.gg/Ea5kbC5wFv) — say what computer and
screen you're using, which step you're on, and what you see. Screenshots
help. No question is too basic; everyone there had a first day too.

---

## Keeping it running

- **Updating:** when you feel like it, open a terminal and run
  `cd ~/homeglow && docker compose pull && docker compose up -d`.
  Your family, chores, and settings are kept. There's no forced update and
  nothing expires.
- **Backup:** **Admin Panel → System → Connections → Backup & restore →
  Download a backup** gives you one file with everything. Do it after setup
  and every so often; keep the file somewhere safe.
- **Safety, in plain English:** HomeGlow is made for your home network
  only, like a note on the fridge. It has no login beyond the admin PIN, so
  **don't** set up port-forwarding or share its address outside your home.
  If you want to check it from away, use a VPN into your home network
  (Tailscale and WireGuard are popular, free options). The full explanation
  is in the [README's Security section](../../README.md#-security).

---

## Words you might run into

- **Server / "the brain"** — the computer that runs HomeGlow and stays on.
  It doesn't need a screen of its own.
- **Docker** — a free tool that runs HomeGlow in a self-contained box, so
  installing and updating it can't disturb anything else on the computer.
- **Terminal** — the text window where you type commands (Part 2). You only
  need it for install and updates.
- **IP address** — your computer's number on your home network, like
  `192.168.1.100`. The `:3000` after it is the "door" HomeGlow answers on.
- **ICS / iCal link** — a private web address a calendar service gives you
  so other apps can read (not change) that calendar.
- **Self-hosted** — it runs in your home, on your hardware. No company
  server, no subscription, your family's data stays home.

---

*Coming from Skylight, Hearth, or Cozyla? The calendar, chores, stars,
meals, lists, and photos you had are all here — the difference is the
hardware is yours and the monthly bill isn't. Welcome home.*
