# House Budget

A household budget dashboard for two people. It shows what is due, what is coming in, what is going out, and a 90-day projected account balance. You sign in with an email and password, the household's data is kept in a Supabase database (in a schema of its own, inside a project shared with another app) that only the household's members can read, and each device keeps its own copy so the app opens and takes edits offline.

Built with Vite, React and TypeScript. Charts use Chart.js. The live app is served by GitHub Pages.

**There are no real figures or names in this repository.** The code starts every household empty. The household's own starting data lives in a private file outside the repo and is imported once, from inside the app (see Starter data).

## Two folders: private archive and public repo

- `~/house-budget` is the original folder. Its git history contains real household figures, so it has **no remote and is never pushed**. It stays on the Mac as a private archive.
- `~/house-budget-public` is a clean copy with one fresh history. It is the public GitHub repo, and **all work happens there from now on**.
- `~/house-budget-private` holds the starter backup file. It is not a git repo and nothing in it is ever committed.

## Run it

```sh
npm install
cp .env.example .env      # then fill in the two values (see Keys)
npm run dev               # http://localhost:5173
npm run build             # type check, then build into dist/
npm run preview           # serves dist/ at http://localhost:4173
```

With no `.env` the app still runs, with no sign-in: everything stays on that device.

## Test it

```sh
npm test            # unit tests: dates, money, forecast, goals, import, matching, sync, backups, the scrub scanner
npm run typecheck
npm run test:rls    # access test against the hosted database (needs the secret key in .env, see Keys)
```

## Keys

| What | Where it may go |
| --- | --- |
| Project URL, publishable key (`sb_publishable_...`) | `.env` (git-ignored), and GitHub repository **variables** `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. They end up in the public app bundle; that is by design. |
| Secret key (`sb_secret_...`) | Only in the git-ignored `.env` on the Mac, as `SUPABASE_SECRET_KEY`, and only for `npm run test:rls`. Never in the app, a commit, a workflow or a chat. |
| Database password | Password manager only. The app and the scripts never need it. |

What a signed-in person can reach is decided by the row level security rules in `supabase/sql`, not by the keys. The URL and publishable key are the same ones the other app in this project uses.

## The database (shared with another app)

House Budget does not have a Supabase project of its own. It lives **inside the project of a different app** (a family chore points app), because the free plan allows two projects. The two apps share the project's URL, its publishable key and its sign-in system, and nothing else.

Everything of House Budget's is in two Postgres schemas:

- `house_budget`: the tables. It is listed under the project's Data API "Exposed schemas", next to `public`.
- `house_budget_private`: two helper functions. Never exposed.

`supabase/sql/0001_house_budget.sql` creates them: a `households` table, `household_members`, and one table per kind of record (accounts, paychecks, bills, due-date notes, goals, entries, categories, rules, CSV layouts, matches, the typical-month snapshot, the forecast settings, device names). Money is whole cents (`bigint`), dates are `date`.

- Row level security is on for every table. A signed-in person can read and write only rows of a household they are a member of. Anyone else, signed in or not, gets nothing, including any other user of the shared project.
- Nobody can add themselves to a household through the app or the API. Members are added by hand, below.
- A delete is a mark (`deleted_at`), so it reaches every device.
- The database refuses to let an older edit overwrite a newer one.

### What must never be touched

The other app's objects are off limits: its tables, functions, policies and data in `public`, its storage, and the project's auth settings.

- Every SQL statement for House Budget names only `house_budget` or `house_budget_private` objects. The one exception is `alter publication supabase_realtime add table house_budget.<table>`, which adds our tables to live updates and leaves the rest of the publication alone. A unit test checks the SQL file for this.
- Run SQL as an explicit script in the SQL editor (the file is one transaction: if anything fails, nothing is kept). **Never** run `supabase db push`, `db reset`, `db pull` or `migration repair` against this project: they compare and rewrite the whole project's history.
- Do not change auth settings (sign-ups, providers, Site URL, redirect URLs, email templates) without deciding what it does to the other app first.
- The app's database client is fixed to the `house_budget` schema, so it cannot address the other app's tables.
- Before changing the schema, take a backup and a before/after snapshot of everything outside our two schemas, and check that the only differences are ours.

### Sign-in and adding a member

Sign-in is email and password, using the shared project's sign-in system. Being able to sign in gives nothing by itself: only household members can see data.

1. Supabase dashboard > Authentication > Users > Add user > Create new user. Enter the email and a password and tick Auto Confirm User. (This adds one user. It changes no setting.)
2. SQL editor: paste `supabase/sql/add-members.sql`, replace the placeholder emails with the real ones, and Run. Do not save the filled-in copy in the repo.
3. That person can now sign in. A sign-in that is not a member sees "This sign-in is not in a household yet" and no data.

### Access test

Two ways to prove the rules, both checking that a member can read and write, that a signed-in outsider reads 0 rows and fails every insert, update and delete on every table and cannot add itself to a household, and that a signed-out visitor gets nothing:

- **In the SQL editor (creates no users):** paste `supabase/sql/rls-test.sql` and Run. It always ends with an error on purpose; the error text is the report ("RLS TEST: N passed, 0 failed"), and ending that way makes the database undo everything the test did.
- **From the Mac (`npm run test:rls`):** signs in for real through the API as two throwaway users it makes and removes with the secret key. Only use it if you are happy to have throwaway sign-ins created in the shared project.

## How sync works

- **The copy on the device.** Each device keeps the whole household's data in the browser's storage (IndexedDB). The app opens from that copy at once, online or not, then refreshes from the database.
- **Live updates.** A change on one device shows on the other within a few seconds. The app also checks again whenever it comes back to the front or the connection returns.
- **Offline.** Edits made offline are saved on the device and queued. A strip at the top says "N changes waiting to sync". They are sent in order when the connection is back. Sending twice is harmless.
- **Two devices change the same thing.**
  - Different fields of the same item (one edits the note, the other the amount): both changes are kept.
  - The same field: nothing is chosen for you. The strip says "1 change needs your choice". Tap Review to compare the two versions side by side and pick one. Until you do, each device keeps showing its own version.
- **A device that was never compared with the database** (after importing a backup or the starter file): for each item the newer edit wins.
- **Sign out** (Settings) hides the copy behind the sign-in. If another household signs in on the same device, the old copy is cleared first.
- Settings shows who is signed in, when the last sync finished, and a Sync now button.
- The forecast settings (horizon, cushion, everyday amount) are shared by the household. The backup reminder is each device's own.

## Starter data

A new household is empty. After the first sign-in the app offers, once, with a preview and a confirm step:

- **Import starter data**: pick `starter-backup.json` (kept in `~/house-budget-private`, outside every repo). The preview shows how many bills, paychecks, goals and entries it holds and how many amounts are marked "estimate" or "confirm". Those marks are kept.
- **Upload this device's data**: shown instead when the browser already holds data from before sign-in existed. It makes that data the household's.
- **Start blank**: add one account nickname and a balance.

These are only offered while the household is empty. The other device then just signs in and gets the data.

## Backups

- Settings > **Send backup** makes a file with everything in it (`house-budget-<device>-<date>-<time>.json`). On a phone it opens the share sheet; on a Mac it downloads. Keep one somewhere safe now and then. The database is the shared copy, and the backup file is the copy you hold yourself.
- Settings > **Receive backup** previews a file, then **Merge** (the newer change wins per item) or **Replace** (this device becomes a copy of the file; a backup of what was here downloads first). On a signed-in device, whatever the merge changed is then synced like any other edit.
- Backup files made by older versions of the app still import.
- A banner reminds you after 7 days or 25 changes, whichever comes first. Settings > Backup reminder changes that.
- Backup files never go in a repo.

## Phones

Open the app's GitHub Pages address, sign in, then add it to the Home Screen:

- **Safari:** Share > Add to Home Screen (leave "Open as Web App" on if it is shown) > Add.
- **Chrome on iPhone:** Share (at the right of the address bar) > Add to Home Screen > Add.

**Can Chrome on iPhone do this, and does it work offline the same?** Yes. Since iOS 16.4, other browsers can add a web app to the Home Screen from their Share menu. WebKit's own note says a site with a standalone manifest "will open as a web app when a user taps its icon", and that this "is true no matter which browser added the website". So the installed app runs on Apple's web app engine either way, not inside Chrome, and offline support works the same. One thing to know: the Home Screen app keeps its own storage, separate from the browser tab, so sign in again inside the app the first time you open it from the icon. (Sources: webkit.org "Web Push for Web Apps on iOS and iPadOS"; Chrome Help "Add a site to your Home Screen".)

Open the app from the icon once while online, so it can store itself for offline use.

## Deploying

Pushing to `main` on the public repo runs `.github/workflows/deploy-pages.yml`: install, test, build with the two repository variables, publish to GitHub Pages. The build fails if the variables are missing.

### Scrub scan before every push

```sh
npm run build
node scripts/scrub-scan.mjs . dist --list ~/house-budget-private/starter-backup.json
```

It reads the private starter file to learn what must not appear (every dollar amount written four ways, every bill, merchant, paycheck, goal and person name, every match word, two fixed terms, and any run of 8 or more digits) and searches the folders for them. It prints `CLEAN` and exits 0, or lists each hit and exits 1. **Do not push unless it prints CLEAN.** The script itself holds no names and no amounts. `scripts/scrub-allow.json` lists the few ordinary long numbers that libraries put in the build (each with its reason).

## Bank balances (optional)

A bank can report the balance, so nobody types it in. It is off until the server side is set up, and the app works the same without it.

How it works:

- In Settings, "Connect a bank" opens the bank link service's own sign-in screen (Plaid). The app never sees a bank password or an account number.
- The connection is kept on the server, in three tables that only the server function `house-budget-bank` can read (`supabase/sql/0002_bank_links.sql`). Signed-in people have no access to them, they are never synced to a device, and they are not in backups.
- You tick which bank accounts make up your balance. Their total becomes the app's balance, with "as of" set to the time it was fetched.
- Charges and deposits: on every refresh (the app opening, coming back to the front, or Refresh now) the app also asks for the recent money out of and into the ticked accounts (the last 14 days, pending included). Each one is saved as an entry, once: its id is a one-way hash made on the server, the same on every phone and the same once a pending charge posts, never the bank link service's id. A pending charge that posts updates its entry and keeps its category and match. A pending charge the bank drops is removed. A category rule sets the category. Purchases never attach to weekly budgets automatically. A charge that looks like a bill or a paycheck is offered as a match, the same as an imported row, and is matched by a tap. Home and Settings show "Charges synced" with the time, or "Couldn't sync charges" with Try again. The time is kept on the device only.
- Typed in first: an entry typed in by hand (its key starts with `manual:`; the stored source is always "import", so the key is what tells) becomes the bank's charge when the bank reports it: same amount, the same place, at most three days apart. The entry keeps its id, category and match, and takes the bank's day, text and pending mark. Hand-entered entries pair with charges one to one, oldest first; one with no charge yet stays as it is. When the charge was already kept as its own entry before it was typed in, the hand-entered entry takes it over and the bank's own entry is taken out, but only when that entry is matched to nothing; otherwise both stay. The server does the same when it hears from the bank.
- Category for a new row (from the bank, a file or a paste): a rule first, then what the newest row from the same place got, then Uncategorized. A category that is set is never changed. A row with none shows a "Needs a category" chip; tapping it picks a category and, unless switched off, saves a rule and sets the place's other Uncategorized rows. "Categorize uncategorized" on Entries shows how many rows it would categorize and changes only their categories.
- Paste charges (Import screen): one charge per line, a date, the place and an amount. Lines become the same rows a bank file gives, so the preview and the duplicate checks are the same. A line that cannot be read is shown, marked, and not saved.
- Function log: each pull writes one line per ticked account with its nickname and counts (returned, pending, kept, dropped and why). Never an id or an amount.
- Sync charges, per account (Settings, bank card): a ticked account's charges come in unless its "Sync charges" switch is off (`bank_accounts.sync_charges`, migration 0010; empty means on). The balance goes by the tick alone. With the switch off, "Remove synced charges" says how many entries the connection brought in for that account and takes out only those: never a row from a file, a paste or one typed in by hand. A removed entry does not come back.
- Pending charges: a charge the bank still shows as pending comes in as an entry right away (batch "Bank, pending", key `bank:` plus our id for it). It shows a small "pending" under its amount. When it posts, the same entry is updated in place and keeps its id, category, note and matches: by the bank's own link to the pending charge, or, when the bank gives none, by account, place, a day within three and an amount the same or within a tenth (a tip). A hold the bank drops is taken out, but only on a pull that brought that account something, so an empty or failed pull removes nothing. Some banks send no pending charges at all; for those, "Paste charges" covers the gap: a pasted row is kept as typed in by hand (key `manual:`), and the bank's row takes it over in place when it arrives.
- Bank and CSV together: a charge that a bank CSV already brought in is not added again (same amount, at most three days apart, descriptions that share enough words). The CSV preview leaves out rows the bank already brought in, the same way. When the descriptions are too different to be sure, both rows are kept.
- Settings, Bank balances, Refresh now lists what the bank reported.
- Faster purchases: on a refresh the function asks the bank link service to look at the bank now (an add-on; when it is not switched on, the refusal is only noted), and points the bank's webhook at itself. When the service then says a bank has news, the function reconciles pending and hand-entered transactions and refreshes the balance. The app imports new charges after checking for overlap with file imports. The webhook is the one request with no sign-in: it is accepted only with the service's own signature (an ES256 token, under five minutes old, holding the hash of the body). `supabase/sql/0008_bought_at.sql` adds the one column this needs.
- What a phone and the server must agree on about a purchase lives in `supabase/functions/_shared/purchases.ts`. The app imports that file and nothing else from the function folders.
- Balances are fetched when the app opens or comes back to the front, at most once every ten minutes for the household, or when you tap "Refresh now". The new balance reaches every device through normal sync.
- Cash accounts count what is available to spend. A card or loan counts as money owed.
- Everything the app is shown has its digits masked in account names, and it only ever gets this project's own row ids.

Setting it up, once:

1. Apply `supabase/sql/0002_bank_links.sql` as an explicit script, the same way as the first one.
2. In the Supabase dashboard, under Edge Functions, Secrets, add `PLAID_CLIENT_ID` and `PLAID_SECRET`. They are never put in this repo, in the app or in chat.
3. Deploy the function: `npx supabase functions deploy house-budget-bank --no-verify-jwt --project-ref <ref>`. The function checks the sign-in itself. This uploads one function and changes nothing else in the project.
4. In the app: Settings, Bank balances, Connect a bank. Then tick the accounts that count.

To stop: "Disconnect" in the same card tells the bank link service to forget the connection and removes it from the server.

## Paying a bill on another day, putting it off, or a payment plan

For one due date of a bill, tap "Change when I pay". It is on every bill: at the top of the form behind the ⋯ button, on each open item, on bills left out until confirmed, and at the top of the bill's own Edit form (where it applies to the next due date still to settle). Planning an open item counts it as still owed; for a bill that is not in the forecast, a switch in the sheet puts it in.

- **Different day**: you will pay this one on another day, earlier or later.
- **Put off**: you are choosing to pay this one late. Quick picks: one week, two weeks, the next payday.
- **Payment plan**: split this one into 2 to 12 payments. "Split evenly" fills them in (weekly, every two weeks or monthly) and each date and amount can be changed. The payments must add up to the bill. Tick a payment when it is paid; the last tick marks the bill paid.

What it does:

- The due date itself never moves. The bill is listed under the day it will be paid, with a badge such as "put off to Dec 18" or "payment plan: 1 of 3 paid, next $60.13 Dec 22".
- The forecast takes the money out on the planned day, or each payment on its own day. The total is the same, so the forecast ends in the same place.
- A put-off bill is "overdue" only once the planned day has passed. Late fee warnings still go by the due date, and the forecast does not add a late fee for you.
- Imported bank rows are suggested as matches around the planned days as well as the due date.
- It applies to that one due date only. To move a bill for good, edit the bill itself. Estimate and confirm marks are not touched, and nothing is marked paid for you.
- "Back to the due date" removes the plan.

The database columns for this are in `supabase/sql/0003_bill_plans.sql`.

**Manual weekly budgets.** On Due, open the bill’s menu to change one date or choose **Edit the bill itself** to update the recurring amount. Unspent budget and overspending do not change the next week. Legacy fields from `0007_running_tab.sql` remain readable. Former tabs are excluded from match suggestions and bulk confirmation. Existing matches can be reviewed and unlinked. Each transaction counts once, even if it has multiple match IDs. Sync keeps the newest match and marks the extra IDs deleted.

A late fee accepted for one due date (so that month stops warning) needs one column: `supabase/sql/0006_fee_accepted.sql`.

The tips log (tips per shift, added up by pay week, never counted as income) needs its own table: `supabase/sql/0005_tips_log.sql`. Run it once in the SQL editor before using a build that has the log.

**Tips into a spending tab.** Settings has a tips card where one spending tab can be picked. New tip entries then go to that tab by default, and each entry can be sent somewhere else or kept as a log line.
- Tips are never income. The paycheck stays at base pay in the forecast, and tips that have not arrived are in no number anywhere. They show greyed out as "expected".
- A tip entry has arrived when the paycheck it is linked to is in as landed (a matched deposit, or an amount typed in), or, with no paycheck linked, once the balance has been read on or after the entry's date.
- Arrived tips add to the tab's allowance for that week. The deposit is already in the balance, so setting the same amount aside leaves safe to spend where it was before the deposit.
- Charges use the week's own allowance first, then the tips. The previous rollover setting applies only to unspent tips.
- "Use tips elsewhere" on a tip entry releases up to the unspent tip amount. Undo a release in the tips log.
- All of it is worked out in one place, `tabWeeks()` in `src/lib/tabs.ts`, which every screen reads.
- The columns and the `tip_releases` table are in `supabase/sql/0009_tips_into_tab.sql`. It is safe to run more than once.

## Importing a bank CSV

Settings > Import bank CSV, in four steps: pick the file, map the columns, preview, save. Nothing is saved before the last step.

- **Mapping:** date, description, and either one amount column or separate debit and credit columns. A status column is optional and is only used to skip pending rows. The layout is remembered under the bank nickname, so the next file from the same bank maps itself.
- **Dates** can be MM/DD/YYYY, M/D/YY or YYYY-MM-DD.
- **What gets stripped:**
  - Every column you do not map is dropped and never stored.
  - Columns whose header looks like an account, card or member number cannot be mapped at all.
  - In descriptions, every run of 4 or more digits (including forms like XXXX1234 or *1234) is replaced with `####` before saving.
- **No doubles:** importing the same file again adds nothing. Two real identical charges on the same day both import once. A row that matches something you typed in by hand (same amount, within 2 days) is shown as a "possible duplicate" and left unticked.
- **Categories:** rules of the form "description contains X, then category Y" are checked in order (Settings > Categories > Import rules). You can change a row's category in the preview and turn that into a rule. Rows with no rule go to Uncategorized.
- **Transfer (not spending)** is a built-in category that is left out of spending totals, the donut and the monthly bars.
- Imported rows count as actual spending and income in Going out and in the monthly bars. If a row is a bill or paycheck the app already tracks, confirm its match after saving (see Matching) so the pair counts once.

## Categories, income streams and goals

- **Categories** (Settings > Categories): add, rename, recolor, reorder and archive. Everything refers to a category by its id, so a rename keeps all history. A category can be deleted when nothing uses it; otherwise move its entries to another category first, or archive it.
- **The "Other" breakdown** (Going out > Other): edit, add or remove its parts. Other is always the sum of its parts, and the donut and typical month follow. Edited values show an "edited" badge and the value it started with.
- **Income streams** (Coming in): add, edit, pause (left out of the forecast) and archive. A stream with landed pay can only be archived, so its history and charts stay. One with no history can be deleted.
- **Check-and-tips weeks** (Coming in): for weekly pay that comes as a check plus cash tips, each combined week can be split into check and tips. The two must add up to the week total. Suggested splits are only applied when you tap "Use suggestion". The averages of the split weeks are offered as planning amounts and only used if you tap "Use".
- **Goals**: add, edit, reorder (drag or arrows), mark done, archive or delete. The set-aside per paycheck follows the order and whoever funds the goal.

## Matching imported rows to bills and paychecks

A bank row for rent and the rent bill in the app are the same money. Matching links them so the pair counts once.

- **Suggestions.** Money out is compared with unpaid bills and open items; money in with paychecks.
  - Bill: the amount is within the larger of $1.00 or 2% of the bill, and the row is dated from 7 days before to 10 days after the due date. Each bill can set its own tolerance, window and match words (edit the bill). A bill that often posts late can be given a longer window.
  - If the amount equals the bill plus its late fee, it is suggested as "may include the late fee".
  - A smaller amount is suggested as a part payment only when a match word fits.
  - Paycheck: within 3 days of the expected land date, or any day in the Friday to Thursday week for a weekly check and tips. The amount does not have to be close, because the planned amount is an estimate.
  - Ranking: match words first, then the closer amount, then the closer date. When two are close, both are shown and you pick.
- **Where.** The CSV preview shows a "Matches" line. Home and Due show "Needs matching (N)". Every imported row has a Match button, and every bill due date and payday has "Find match". A row with a suggestion that is not confirmed yet is marked "may double count".
- **Confirm.** Nothing is matched until you tap Confirm. A matched bill shows as paid with the row's amount and date. Several rows can pay one bill ("partly paid $X of $Y" until they reach the amount), and several deposits can make up one paycheck (its actual is their sum). If a payday already has an amount you typed in, you choose "Use imported" or "Keep". Confirming a match never clears an "estimate" or "confirm" badge on the bill or paycheck itself.
- **Unmatch.** One tap. The bill or payday goes back exactly as it was, because a match is a separate link and never rewrites it. "Not a match" stops a row from asking.
- **The counting rule.** A matched pair counts once, at the row's amount and date; the scheduled bill or paycheck no longer counts. Unmatched imported rows count on their own. Unmatched bills and paychecks count as before. Transfers never count. A bill paid by a match drops out of the forecast like any paid bill; a partly paid one keeps only what is still owed.

## Comparing two versions

When two devices changed the same field of the same item (or after merging a backup file), each conflict can be tapped to compare the two versions: this device and the other, with the device name and when each was changed, every field listed and the changed ones highlighted. Money is shown as dollars and dates as "Sun Nov 29". On a phone the two versions stack; on a wide screen they sit side by side.

Choose "Keep this device's" or "Keep the other's" per conflict, or "Keep all mine" / "Keep all theirs". Nothing changes until you tap **Apply**. For live sync nothing is picked in advance. After merging a backup file the newer version is already kept unless you switch it.

## Reordering

Goals, categories (and the parts inside a category) and import rules can be reordered by dragging the ⠿ handle. Dragging starts only from the handle, so the rest of the row scrolls the page as usual, and the page scrolls by itself near the top and bottom. The order saves when you let go. The up and down arrow buttons are still there (on Categories they appear after tapping "Edit order with arrows"), and the handle also takes the keyboard: Up, Down, Home and End.

## Saved CSV layouts

Settings > Import a CSV or manage layouts. Each saved layout shows its name, bank nickname, mapped columns, date style, when it was last used and how many imports used it. A layout can be renamed, edited (using the header names stored with it), duplicated or deleted. It holds header names only, never rows; account and card number columns are not stored and cannot be mapped. Deleting a layout leaves imported rows untouched.

## The entries list and bulk recategorize

Going out > All entries lists every entry and imported row, with filters for date range, account, category, import batch and a text search.

- **Select** turns on select mode: tick rows, or "Select all N filtered".
- **Set category** moves the selected rows, including to "Transfer (not spending)". Matched rows keep their matches. A matched row can only become a transfer after you agree to unmatch it.
- **Make a rule from this** starts a rule from a word the selected descriptions share. After saving it, you are shown how many past rows it would change and can apply it to them.
- **Undo** puts back the last bulk change, including any matches it removed.

## How the numbers work

- Money is stored as whole cents. Dates are plain calendar dates in Mountain time.
- The forecast starts from the account balance at its "as of" time. It adds pay on the day it is expected to land, subtracts unpaid bills on their due dates, and (if switched on) subtracts the everyday spending amount for each day after.
- Pay that landed on or before the "as of" time is assumed to be in the balance already.
- Open items and bills that are left out of the forecast do not count until you choose "Still owed".
- Anything marked "estimate" or "confirm" stays marked until you edit it and set it to confirmed. That holds through the database, the copy on the device, backups and the starter import. Nothing is ever confirmed for you.

## Rules

- Household money only.
- Accounts are known by a nickname. The app and the database have no field for bank, card, loan or ticket numbers, and none may be added.
- One exception, only if bank balances are switched on (see Bank balances): the server keeps the bank link service's connection token and its ids for the linked accounts, in tables no signed-in person and no device can read. They are never in the app, in sync, in a backup or in this repo.
- Record ids are random UUIDs made by the app, never anything from a bank, and never contain 8 digits in a row.
- Bank CSV imports keep only the date, amount, masked description and category. Account and card number columns cannot be mapped, and digit runs in descriptions are masked. The CSV file itself stays on the device it was picked on.
- No analytics, no telemetry, and no fonts or scripts from other sites. The only network calls are to the app's own files and to the household's Supabase project. The one exception: tapping "Connect a bank" loads the bank link service's sign-in screen from its own site, and only then.
- No real figures or names in the repo, ever: tests use made-up households. Run the scrub scan before every push.
- Never commit `.env` files, keys, certificates, backups or bank exports. `.gitignore` covers `.env*` (except `.env.example`), `*.csv` (except the made-up test fixtures), `exports/`, `backups/`, backup JSON, `*.pem` and `*.key`.
- Only the project URL and the publishable key go in the app or in GitHub variables (see Keys).

## Folders

- `src/lib`: dates, money, schedules, forecast, goals, categories, check-and-tips splits, CSV import and layouts, matching, bulk edits, reordering, backup files, reminder, migrations, storage (pure logic, unit tested)
- `src/lib/remote`: the database side: row mapping, the outbox and conflict rules, the Supabase client
- `src/screens`: Login, Setup, Home, Due, Coming in, Going out, Charts, Goals, Settings, Categories, Import, Entries
- `src/ui`: shared pieces (forms, sheets, chart wrapper, bill rows, the compare view)
- `supabase/sql`: the `house_budget` schema and access rules, and the add-members snippet
- `tests`: unit tests; `tests/fixtures`: a made-up household, made-up bank files and old-format backups
- `scripts/scrub-scan.mjs`: the scrub scan; `scripts/rls-test.mjs`: the access test; `scripts/make-icons.mjs`: redraws the app icons
- `.github/workflows/deploy-pages.yml`: the GitHub Pages deploy
