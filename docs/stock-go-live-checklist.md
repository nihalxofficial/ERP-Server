# Size-Wise Stock System — Go-Live Checklist

Follow these steps **in order** so no stock is double-counted or missed during rollout:

1. **Download a fresh backup**
   - In ERP Settings → Backups, click **Create backup** and download the `.enc` file locally (keep it safe before any schema/stock change).
   - Pre-change snapshot taken during setup: `backup id #36` (`erp-backup-2027-01-01T08-53-13.json`).

2. **Pause WooCommerce order webhooks**
   - In each store's WooCommerce → Settings → Advanced → Webhooks, temporarily set `order.created`, `order.updated`, and `order.deleted` to **Paused**.

3. **Deploy backend & frontend**
   - Pull latest `main` in both `ERP-Server` and `ERP-Enterprise-Resource-Planning`.
   - In `ERP-Server`:
     ```bash
     npx prisma generate
     node scripts/migrate-task2-size-stock.mjs
     npm run db:push
     npm run build
     ```
   - Restart the Node.js app (or `touch tmp/restart.txt` on cPanel).
   - Build & restart the Next.js frontend.

4. **Enter counted opening stock per size**
   - Count physical warehouse stock for every product and size.
   - Set opening quantities via **Products → Stock in/out (Set exact qty)** or bulk stock.
   - For every **sized product**, set its blank `""` row stock to `0` (new size rows automatically default to `10` until set, and blank `""` rows on sized products are excluded from totals).

5. **Run the go-live backfill script (dry-run first!)**
   - Preview without changing anything:
     ```bash
     node scripts/go-live-order-stock-lines.mjs --dry-run
     ```
   - Verify `[NEEDS REVIEW]` lines and `outQty` / `returnedQty` counts.
   - Execute for real (does **NOT** modify `ErpProductMeta.stock`):
     ```bash
     node scripts/go-live-order-stock-lines.mjs
     ```
   - Resolve any `needsReview = true` lines by picking the correct size.

6. **Resume webhooks and resync**
   - Re-enable the paused WooCommerce order webhooks (`Active`).
   - Trigger a courier reconcile run (`/api/courier/reconcile`) so active parcels have up-to-date lowercase `lastStatus`.

7. **Download a new backup**
   - In ERP Settings → Backups, create and download a new backup (this backup now includes `OrderStockLine` and every `size` column).
