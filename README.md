# Expense Tracker (PWA + Supabase + weekly Google Sheet backup)

A two-person expense tracker that costs nothing to run.

- **App**: static PWA (plain HTML/CSS/JS, no build step) hosted on GitHub Pages
- **Data**: Supabase Postgres (free tier), protected by login + row-level security
- **Backup**: a GitHub Actions job copies everything into a Google Sheet every week

Features: add expenses (amount, **person**, category, date, note) · add your own categories · edit entries · strike entries out (and restore them) · entries grouped date-wise with daily totals · month navigation · **person filter** (Everyone / each person) that applies to the list, the totals and the chart · "by category" donut + ranked bars (selected month / last 3 months / this year / all time) where **tapping a category shows its entries**.

## Updating an existing install (adding the "person" feature)

Do these in order:

1. Open `supabase/migration_002_people.sql`, **edit the two names and login emails** in the `insert into public.people` block, then run it in Supabase **SQL Editor**. Existing expenses are assigned to a person by matching the email of whoever added them; anything unmatched shows as "Unassigned" and can be fixed with Edit.
   It also grants the table permissions the app and backup need, so it fixes the earlier `403 permission denied` errors too.
2. Push the new app files to GitHub (the Pages site updates in a minute). Open the app and reload once or twice so the new version replaces the cached one.
3. Re-run the backup (Actions → Run workflow). The sheet gets a new **Person** column.

Running step 1 first is safe: the old app keeps working until step 2.

> Entries can only be **struck out, never deleted** from the app. Struck-out entries stay in the database and the backup, and are excluded from totals and charts.

---

## 1. Supabase (database + login) — ~10 minutes

1. Create a free project at <https://supabase.com> (note the database password somewhere safe).
2. Open `supabase/schema.sql`. **Change the email addresses at the bottom** to the two people who will use the app. There are two places: the login allow-list, and the `people` list (the name shown in the app plus that person's login email, which pre-selects "you" when adding an expense).
3. In Supabase: **SQL Editor → New query →** paste the whole file **→ Run**. You should see "Success".
4. **Authentication → Users → Add user → Create new user**. Create one account per person (use the same emails as step 2, set a password, tick "Auto Confirm User").
5. In the Authentication settings, turn **off "Allow new users to sign up"** (menu names move around a bit; look under Sign In / Providers). Even if you forget, the database only lets the two allowed emails in.
6. Click **Connect** at the top of your project (or **Settings → API Keys**): copy the **Project URL** and the **publishable key** (`sb_publishable_...`, or the legacy `anon` key) into `config.js`.
   Never put the secret / `service_role` key in `config.js`.

## 2. Host the app on GitHub Pages — ~5 minutes

1. Create a new GitHub repository (**public** — free GitHub Pages needs a public repo on free accounts) and upload/push everything in this folder.
   Your expense data is **not** in the repo, only the app code. The anon key in `config.js` is designed to be public.
2. **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save.**
3. After a minute your app is live at `https://<your-username>.github.io/<repo-name>/`.

Install it on the phone:
- **iPhone**: open the link in **Safari → Share → Add to Home Screen**
- **Android**: open in Chrome → menu → **Install app**

## 3. Weekly backup into Google Sheets — ~15 minutes

1. Create a Google Sheet (any name). Copy the long **sheet ID** from its URL (`.../d/<SHEET_ID>/edit`).
2. In <https://console.cloud.google.com>: create a project → **APIs & Services → Library → enable "Google Sheets API"**.
3. **IAM & Admin → Service Accounts → Create service account** (any name) → open it → **Keys → Add key → Create new key → JSON**. A file downloads.
   (If key creation is blocked, you are likely on a managed Workspace account; use a personal Google account for this.)
4. Open the downloaded JSON, copy the `client_email` value, and **share your Google Sheet with that email as Editor**.
5. In your GitHub repo: **Settings → Secrets and variables → Actions → New repository secret**. Add four secrets:

   | Secret name | Value |
   |---|---|
   | `SUPABASE_URL` | your Project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Settings → API Keys → the legacy `service_role` key (**secret**). The new `sb_secret_...` key is untested with this script |
   | `GOOGLE_SERVICE_ACCOUNT_JSON` | the entire contents of the downloaded JSON file |
   | `GOOGLE_SHEET_ID` | the sheet ID from step 1 |

6. **Test it now**: repo → **Actions → "Weekly backup to Google Sheet" → Run workflow**. When it goes green, open the sheet. You should see a `Latest` tab and a `Backup YYYY-MM-DD` tab.

From then on it runs automatically every **Monday 02:00 IST**. The sheet keeps `Latest` plus the last 12 weekly snapshots. If a run ever fails, GitHub emails you.

### Things worth knowing

- **Scheduled workflows pause after 60 days without repo activity** (GitHub rule for public repos). If you never touch the repo, re-run the workflow manually now and then, or just push a tiny commit every couple of months. Check the Actions tab occasionally.
- **Supabase free projects pause after about a week of inactivity.** Daily use by two people prevents it, and the weekly backup also counts as activity. If it ever pauses, click "Restore" in the Supabase dashboard.
- **The backup refuses to overwrite a populated sheet with an empty one**, so a database accident cannot silently wipe your backup.
- **Restoring from the sheet is manual**: export the `Latest` tab as CSV and import it via Supabase → Table Editor (or ask for a small restore script). Try a restore once so you know it works.
- **Offline**: the app opens offline and shows the last saved copy, but **new entries and edits need a connection** (the form keeps what you typed if saving fails). The Supabase library comes from a CDN and is cached after the first online load.
- Free-tier limits change; check Supabase and GitHub pricing pages if usage ever grows (for two people tracking daily expenses, you will be nowhere near them).

## Project layout

```
index.html, styles.css, app.js   the app
sw.js, manifest.webmanifest      offline + "install to home screen"
config.js                        your Supabase URL + anon key (edit this)
icons/                           app icons
supabase/schema.sql              tables, security rules, permissions, starter data (fresh installs)
supabase/migration_002_people.sql  upgrade for an existing database (adds people)
scripts/backup.mjs               Supabase -> Google Sheet (no dependencies)
.github/workflows/backup.yml     weekly schedule
```

## Run locally

Any static server works, for example `python3 -m http.server 8000` in this folder, then open <http://localhost:8000>. (Service workers need `localhost` or HTTPS.)
