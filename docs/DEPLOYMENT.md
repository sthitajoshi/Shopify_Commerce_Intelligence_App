# Deployment: Vercel + Neon

Production setup: **Vercel** hosts the Next.js app, **Neon** hosts PostgreSQL, and **GitHub Actions** calls the
scheduled sync every 15 minutes. Each step below needs your own accounts. Do them in this order.

## 1. Neon (database)

1. Go to neon.tech → **New project**. Pick Postgres 16+ and a region close to your Vercel functions. Vercel's default
   is `iad1` (Washington, D.C.), so choose AWS us-east-1 there.
2. Dashboard → **Connect**. Copy two connection strings for the same database and role:
   - **Pooled** (the host contains `-pooler`) → `DATABASE_URL`
   - **Direct** (toggle "Connection pooling" off) → `DIRECT_URL`

   Both must end with `?sslmode=require`.

3. Optional: create a separate Neon **branch** for Vercel preview deployments, so a preview build never migrates production.

## 2. GitHub (repository)

1. Create a **private** repository and push this project. `.env` is gitignored. Run `git status` before pushing and check that no secret file is listed.
2. The workflow `.github/workflows/scheduled-sync.yml` is included. It does nothing until step 5 is done.

## 3. Vercel (app)

1. vercel.com → **Add New → Project** → import the GitHub repository. Vercel detects Next.js. Keep the defaults:
   it runs `npm run vercel-build`, which is `prisma generate && prisma migrate deploy && next build`.
   Migrations therefore run before every production build, and a failed migration fails the deployment.
2. **Settings → Environment Variables**. Scope these to **Production**; for Preview, use the Neon branch from 1.3 or leave them unset:

   | Name                                     | Value                                                                                                                      |
   | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
   | `APP_URL`                                | `https://<your-project>.vercel.app`, with no trailing slash. Set it after the first deploy shows the domain, then redeploy |
   | `DATABASE_URL`                           | Neon **pooled** string                                                                                                     |
   | `DIRECT_URL`                             | Neon **direct** string                                                                                                     |
   | `SHOPIFY_API_KEY` / `SHOPIFY_API_SECRET` | From the Shopify Dev Dashboard (analytics app)                                                                             |
   | `SHOPIFY_SCOPES`                         | `read_products,read_orders`                                                                                                |
   | `SHOPIFY_API_VERSION`                    | `2026-10`                                                                                                                  |
   | `TOKEN_ENCRYPTION_KEY`                   | New 32-byte base64 value. **Do not reuse the local one**                                                                   |
   | `SESSION_SECRET`                         | New random value                                                                                                           |
   | `CRON_SECRET`                            | New random value. Vercel Cron sends it automatically                                                                       |
   | `LOG_LEVEL`                              | `info`                                                                                                                     |

   Generate each secret with:

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   **Never change `TOKEN_ENCRYPTION_KEY` after stores are connected.** Their stored tokens could no longer be
   decrypted, and every store would have to reconnect.

3. Deploy. Check the build log for "All migrations have been successfully applied" (or "No pending migrations"), then open the URL. You should land on `/connect`.
4. Function duration: the sync routes declare `maxDuration = 300`. On plans with Fluid compute this is allowed.
   If your plan caps duration lower, the sync still works: it saves a checkpoint, and the next tick resumes it.
5. `vercel.json` adds a daily Vercel Cron call to `/api/cron/sync` as a backstop.

## 4. Shopify (point the app at production)

In the Dev Dashboard, open the analytics app → create a new **version**:

- App URL: `https://<your-project>.vercel.app`
- Redirect URL: `https://<your-project>.vercel.app/api/auth/shopify/callback`

Release the version. Then open the production URL, connect the dev store and approve.

## 5. GitHub Actions (15-minute schedule)

Repository → **Settings → Secrets and variables → Actions**:

- Secret `CRON_SECRET`: the same value as in Vercel.
- Variable `APP_URL`: the production URL.

Then go to **Actions → scheduled-sync → Run workflow** to test it. The log should show `{"data":{"stores":[...]}}` with HTTP 200.
GitHub may delay scheduled runs by a few minutes under load. That is harmless, because syncs are incremental.

## 6. Verify the deployment

Don't treat the deploy as done until all of these pass:

- [ ] `/connect` → OAuth → `/dashboard` shows the store name, currency and timezone.
- [ ] `/sync` shows a SUCCESS initial run for Products and for Orders & refunds.
- [ ] `/dashboard` figures match Shopify Admin → Analytics → Sales over time for the same range, within the documented differences (`docs/RECONCILIATION.md`).
- [ ] `/reconciliation` shows PASS, including the Shopify order-count check.
- [ ] A manual GitHub Actions run returns HTTP 200, and a new SCHEDULED run appears on `/sync`.
- [ ] `curl -X POST https://<app>/api/cron/sync` without the header returns 401.
- [ ] Response headers include `Strict-Transport-Security` and `X-Frame-Options: DENY`.

## Rollback

- **App:** Vercel → Deployments → choose the previous deployment → **Promote to Production**.
- **Database:** migrations here are additive. To undo data changes, Neon's **point-in-time restore** can create a branch at a timestamp before the deploy.
