# Google Integration

Connecting a Google account gives HomeGlow two things:

- **Google Calendar** — two-way sync. Events from the calendars you choose appear
  in the Calendar widget, and events you create on the wall display are written
  back to Google.
- **Google Photos** — photos you pick appear in the Photo widget slideshow.

Both run through a **Google Cloud OAuth client that you create and own**. HomeGlow
ships no shared credentials, so nothing about your calendar or photos passes
through anyone else's project.

> **This takes about ten minutes**, and most of it is in the Google Cloud Console
> rather than HomeGlow. The steps people miss are **enabling the right
> Photos API** (§2 — two have nearly identical names), **the redirect URI
> scheme** (§3), and **publishing the consent screen** (§4) — a setup left
> in Testing silently stops syncing after 7 days.

## 1. Create the OAuth client

In the [Google Cloud Console](https://console.cloud.google.com/):

1. Create a project, or pick an existing one.
2. **APIs & Services → OAuth consent screen.** Choose **External**, fill in the
   app name and your email. You do **not** need to submit for verification —
   see [Verification](#verification-and-what-it-does-not-mean) below. The user
   type also decides token lifetime: an **Internal** app (Google Workspace
   accounts only) has no Testing status, so its refresh tokens do not expire
   after 7 days — but only accounts in your Workspace organization can connect
   to it.
   - If the display serves only your own account, **Personal** is the simplest
     choice: pick it when you create the project. A Personal app needs no
     verification, has no 7-day token expiry, and has no Publish step —
     publishing status does not apply to it. Only the account that created it
     can authorize it, and an existing External project can't be switched to
     Personal — that needs a new project.
   - Otherwise use **External** (a personal Gmail account can't use Internal),
     and publish it in §4.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID.**
   Application type: **Web application**.
4. Leave the redirect URI blank for now — HomeGlow will tell you exactly what to
   paste in §3.
5. Keep the **Client ID** and **Client secret**.

## 2. Enable the APIs

**This is the step that most often goes wrong**, because nothing fails at setup
time — the APIs are only touched once you actually use a widget. When it does
fail, HomeGlow shows Google's own error, which names the missing API and links
straight to the console page that enables it.

Under **APIs & Services → Library**, enable:

| API | Needed for |
|---|---|
| **Google Calendar API** | the Calendar widget |
| **Google Photos Picker API** | the Photo widget |

**Enable the Picker API, not the Library API.** The two have confusingly similar
names and it is easy to enable the wrong one: picking photos goes through
`photospicker.googleapis.com`, and downloads come straight from the URL the picker
hands back. The older `photoslibrary.googleapis.com` is not used by this flow.

If you enable the wrong one, picking fails with a 403 whose message names the API
you are missing — read it rather than guessing. Google caches the disabled state
briefly, so give it a minute or two before retrying.

## 3. Give HomeGlow the credentials

**Admin Panel → System → Connections → Google.**

1. Paste the **Client ID** and **Client secret**, then **Save Credentials**.
2. Look at the **Redirect URI** field. HomeGlow derives it from the address you
   are using, and there is a copy button beside it. **Copy that exact value** and
   add it to your OAuth client in the Cloud Console under *Authorized redirect
   URIs*. It must match character for character and must end in
   `/api/connections/google/callback`.

> **If the Redirect URI shows `http://` but you reach HomeGlow over HTTPS**, the
> field is editable — correct the scheme by hand and save. Google refuses any
> non-`localhost` redirect URI that is not HTTPS, so an `http://` value cannot be
> registered at all, and registering the `https://` form while HomeGlow sends
> `http://` produces `redirect_uri_mismatch`. This happens when TLS is terminated
> by a reverse proxy in front of the container.

Plain HTTP is fine without any of this if you reach HomeGlow at
`http://localhost:<port>` — Google exempts loopback addresses.

## 4. Authorize

1. **Publish the consent screen first.** In the Cloud Console, go to
   **APIs & Services → OAuth consent screen** and click **Publish app** so the
   status reads **In production**. A new app starts in *Testing*, where Google
   expires refresh tokens after **7 days** — sync works for a week and then
   silently stops, with new events simply not appearing. (Google may ask you to
   fill in the app's branding details — homepage and privacy policy links —
   before the Publish button is available.)
2. Click **Authorize with Google** and complete the consent screen in the popup.

Because the app is unverified, Google shows an **"unverified app"** warning. Choose
**Advanced → Go to \<your app\> (unsafe)** to continue. That warning is about
Google not having reviewed *your own* OAuth client; the credentials never leave
your project.

Once connected, the panel shows the account and what it granted.

> **If you publish after authorizing**, authorize again: a refresh token issued
> while the app was in Testing keeps its 7-day expiry even after you publish.
> Only a token minted after publishing lasts.

> **"Personal mode" is not the Publish step.** The user type is chosen once, when
> the project is created — an existing External project can't be switched to it.
> And the "Personal use" section on Google's verification pages is about *brand
> verification*, not publishing: it doesn't stop the 7-day expiry. Only publishing
> the consent screen does that, and publishing needs no verification. If your
> project is already Personal, there is nothing to publish — Personal apps have
> no 7-day expiry at all (see §1).

## 5. Calendars

**Calendar widget → settings → Add source → Google.** Calendar sources are
configured on the widget itself, not in the Admin Panel — the same place photo
sources live. Pick which of the account's calendars to show; each keeps its own
colour. Calendars shared with the account appear alongside its own.

## 6. Photos

**Photo widget → settings → Add source → type `Google Photos`.** Save the source
first, then use **Pick photos in Google Photos**. That opens Google's own picker
in a new tab, where you select the photos you want. HomeGlow polls until you are done, then
downloads the selected photos and lists them, with a delete button per photo.

> **Why a picker rather than browsing your albums?** Google removed the broad
> `photoslibrary.readonly` scope on 2025-03-31. The replacement scope only exposes
> media that the app itself created — which for HomeGlow is nothing. Picking is
> now the supported way for an app to reach photos you already have, and it means
> HomeGlow only ever sees the photos you explicitly hand it.

## Verification, and what it does not mean

Google requires apps requesting *sensitive* or *restricted* scopes to pass
verification **before publishing them to the general public**. A self-hosted
HomeGlow serving one household is not that: you created the OAuth client, you own
the project, and you are its only user. The unverified-app warning in §4 is the
normal and expected path.

Two things do change under verification pressure, and both are worth knowing:

- **Accounts enrolled in [Google's Advanced Protection Program](https://landing.google.com/advancedprotection/)
  cannot use unverified apps at all.** Authorization fails with
  `Error 400: policy_enforced`. This is **not** specific to Photos — an
  APP-enrolled account is refused even for Calendar alone. Use a different
  account for the display, or leave the program.
- **Publishing status affects token lifetime.** An app left in *Testing* issues
  refresh tokens that expire after **7 days**, which will disconnect your display
  every week. Set the consent screen to **In production** (this does not require
  verification) so the connection persists — see §4.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `Error 400: redirect_uri_mismatch` | The Redirect URI in HomeGlow and the one registered in the Cloud Console differ. Compare them character for character, including the scheme — see §3. |
| `Error 400: policy_enforced` | The Google account is enrolled in Advanced Protection, which refuses unverified apps. Use a different account. |
| Photo picking fails with a 403 | The **Photos Picker API** is not enabled — see §2. Note it is a different API from the similarly named Photos Library API; the error message names the one you are missing. |
| Connection drops every week | The OAuth consent screen is still in *Testing*. Set it to *In production*. |
| Calendar events do not appear | Check the calendar is selected in **Calendar sources**, and that the Google Calendar API is enabled. If sync worked and then stopped after about a week, the refresh token expired — the consent screen is still in *Testing*. Set it to *In production* and re-authorize (see §4). |
