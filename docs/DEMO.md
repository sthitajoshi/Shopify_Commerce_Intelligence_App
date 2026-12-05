# Demo Script (about 12 minutes)

Run this against the **real development store**, after seeding and an initial sync. Every number shown must come
from Shopify through the sync. Do not demo with the test fixtures.

## Before the demo (checklist)

- [ ] Dev store seeded (`npm run seed:dev-store -- --confirm`) and connected; `/sync` shows SUCCESS for both entities.
- [ ] Shopify Admin open in a second tab at **Analytics → Reports → Sales over time**, same date range as the app.
- [ ] The manual comparison table in `docs/RECONCILIATION.md` filled in with today's numbers.
- [ ] One extra order ready to create in Shopify Admin during the demo (for the live sync step).
- [ ] `npm run test:all` green on the demo machine; terminal ready.

## 1. Problem and approach (1 min)

"Merchants need trustworthy sales numbers by product, SKU and category. The hard parts are not the charts. They are
correct definitions (gross vs net, discounts, returns on the refund date, store timezone), reliable sync, and proving
the numbers match Shopify." Show `docs/ARCHITECTURE.md` diagram: Shopify layer → transform → canonical tables → metrics.

## 2. Connect (1 min)

Sign out → `/connect` → enter the store → Shopify consent (read-only scopes) → back on `/dashboard`.
Point out: HMAC, state and timestamp checks; tokens encrypted; the initial sync started automatically.

## 3. Sync engine (2 min)

`/sync`: initial runs with exact inserted / updated / unchanged counts and the window synced.

- Create the prepared order in Shopify Admin, then click **Sync now**. The indicator shows "Syncing…", then the new
  INCREMENTAL run reports 1 inserted order.
- Click **Sync now** again: 0 inserted, 0 updated. Re-runs never duplicate data.
- Mention: per-page transactions with fenced checkpoints, resume after timeout, cursor only advances on success,
  scheduled every 15 minutes by GitHub Actions.

## 4. Dashboard (3 min)

- KPI cards: hover a definition tooltip (e.g. Net sales = Gross − Discounts − Returns).
- Switch 7 / 30 / 90 days. With only 30 days synced, the comparison says "unavailable" rather than showing fake growth.
- Chart: gross, net and returns lines; toggle the **table view**. Returns appear on the refund date.
- Refund breakdown: returns vs shipping refunded vs tax refunded.

## 5. Products (2 min)

`/products`: switch product → SKU → category. Sort by returns, search "tee". Show an unsold product listed with zeros,
and the variant without a SKU. Category totals add up to the dashboard KPIs.

## 6. Trust: reconciliation (2 min)

- `/reconciliation`: all checks PASS, including **Shopify's own order count** for the period.
- Put the Shopify "Sales over time" report next to the dashboard: compare Gross sales, Discounts, Returns, Net sales and
  Orders. Explain any difference using `docs/METRICS.md` "Known differences" (e.g. Shopify's Total sales includes
  shipping and tax).

## 7. Quality and security (1 min)

Terminal: `npm run test:all` (unit + integration on real Postgres). Mention architecture tests that enforce the
layering, the CSP nonce, origin check on POSTs, and that no customer PII is requested. Show `docs/SECURITY.md` known limitations.

## Likely questions

| Question                                           | Answer                                                                                                |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Why is the comparison missing?                     | The previous period isn't fully synced; comparing against unsynced days would invent growth           |
| Why doesn't Net sales match Shopify's Total sales? | Total sales includes shipping and taxes; compare Net sales                                            |
| What if a sync dies halfway?                       | The run is PARTIAL or FAILED, the checkpoint stays, the cursor doesn't move, and the next run resumes |
| How would you add WooCommerce?                     | New client, DTOs, mappers and sources; tables, metrics and UI unchanged (`docs/ARCHITECTURE.md`)      |
| What's not done?                                   | Rate limiting, uninstall/GDPR webhooks, deletion detection for products (`PROJECT_STATUS.md`)         |
