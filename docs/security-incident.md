# If something goes wrong: a security checklist

For a leak, a break-in, a bad deploy that exposed data, or a lost key. Work down the list; don't skip step 1. The
Artificer isn't a lawyer: the notice rules in step 3 are a map of what to check, not legal advice. Background:
the project note `claude/quest-log-0004-health-data-rules.md` (issue #67).

## 1. Write down the time, then stop the leak

- **Note the date and time you found out.** Notice deadlines count from discovery.
- **A bad deploy:** roll back in the Cloudflare dashboard (Workers → `quest-log` → Deployments → roll back to the
  last good one), then revert the PR on `dev` and release the revert.
- **A leaked Cloudflare API token or GitHub token:** revoke it in that service's settings, then check its recent
  activity.
- **A leaked push key (`VAPID_PRIVATE_JWK`):** make a new pair with `npm run vapid`, put the public key in
  `wrangler.jsonc`, then `npx wrangler secret put VAPID_PRIVATE_JWK` and deploy. Devices subscribed with the old key
  may stop getting reminders until they turn them on again; try it on staging first.
- **Claude connector grants you no longer trust:** delete everything in `OAUTH_KV`. Everyone has to connect
  Claude again. Not tried yet; look at `keys.json` before the last command:

  ```bash
  npx wrangler kv key list --binding OAUTH_KV --remote > grants.json
  node -e "require('fs').writeFileSync('keys.json', JSON.stringify(require('./grants.json').map((k) => k.name)))"
  npx wrangler kv bulk delete keys.json --binding OAUTH_KV --remote
  ```

- **One person's sync code leaked:** that's theirs to fix, and Settings already shows how ("Does someone else
  have your code?"). Nothing for the server to do.

## 2. Work out what could have been seen

| Where                  | What's there                                                               | Readable without a sync code?   |
| ---------------------- | -------------------------------------------------------------------------- | ------------------------------- |
| D1 (`quest-log`)       | quests, tiny steps, XP, loot, badges, active days, reminder times          | **Yes**                         |
| D1 (`quest-log`)       | the vault: check-ins, notes, moments' text, profile and name, medicine log | No (AES-256-GCM)                |
| D1 (`quest-log`)       | check-ins Claude logged, waiting in the drop box (`inbox`)                 | No (locked with the public key) |
| D1 (`quest-log`)       | a Claude-logged check-in on an account whose app hasn't made the key yet   | **Yes**                         |
| R2 (`quest-log-media`) | moment and check-in files                                                  | No (encrypted on the device)    |
| KV (`OAUTH_KV`)        | Claude connector grants and tokens                                         | Tokens, yes                     |
| Nowhere                | sync codes (only their SHA-256 hash is stored), emails (the app has none)  | —                               |

Write down which rows were touched, how many accounts, and whether any **readable** health details could be
among them: a medicine typed into a quest name, or a Claude-logged check-in.

## 3. Decide who has to be told (ask a lawyer before sending anything)

- **FTC Health Breach Notification Rule**, if unsecured health information was exposed. People must be told
  without unreasonable delay and within 60 calendar days of discovery. The FTC is told on its online form
  (https://www.ftc.gov/business-guidance/health-breach-form): at the same time as the people if 500 or more are
  affected, otherwise by the 60th day of the next year. Sealed data probably counts as secured; that's a question
  for the lawyer.
- **Illinois Personal Information Protection Act.** Its "personal information" includes a name with medical
  information. The server holds no names, which may matter. If more than 500 Illinois residents must be told, the
  Illinois Attorney General is told too.
- **Other states** (Washington, Nevada, California, and others): see note 0004.
- **No email addresses.** Quest Log can't write to anyone. The FTC Rule has substitute-notice provisions for when
  there's no contact information; ask what counts here.

## 4. Tell people in the app (the only channel there is)

1. Add an entry at the **top** of `NEWS` in `src/core/news.ts`, with a new `id` (for example
   `2027-01-security`), a plain title ("Security notice: …") and a body that says what happened, what was and
   wasn't seen, what you've done, and what they should do. Use the template below.
2. Add a dated "Security notices" section to `public/privacy.html` with the same text.
3. Ship it the same day: PR into `dev`, check on staging, release to `main`.

Limits to know: the note shows once, after the opening screen, to people who already use the app. Someone who
opens it for the first time never sees it, and someone who doesn't open the app won't see it until they do. The
privacy page is the lasting record.

**Template**

> **Security notice, [date].** On [date] we found that [what happened, in one sentence]. [What could be seen:
> e.g. "quest names and XP of N accounts"]. Your check-ins, notes, moments and medicine log are encrypted on your
> device and could not be read. We have [what you did]. You don't need to do anything / Please [action, e.g.
> "connect Claude again"]. Questions: hire.jerry.vrabel@gmail.com.

## 5. Afterwards

- Write a short account of what happened in the project (`claude/quest-log-incident-YYYY-MM-DD.md`): timeline,
  cause, what was exposed, who was told and when.
- Fix the cause test-first: a test that fails the way the incident happened.
- Update this checklist with anything it missed.
