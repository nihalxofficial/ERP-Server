/**
 * Backfill old SteadFast payouts into PayoutSync header fields and PayoutParcel.
 * Never estimates per-parcel charges (real /payments/{id} has payment-level charges only).
 *
 * Usage:
 *   node scripts/backfill-payout-parcels.mjs --dry-run   (default)
 *   node scripts/backfill-payout-parcels.mjs --apply
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
require("dotenv/config");
const { prisma } = require("../dist/prisma");
const { getSteadfastPayments } = require("../dist/utils/steadfast");
const {
  syncPayoutDetailAndParcels,
} = require("../dist/modules/accounts/accounts.service");
const { runWithStore } = require("../dist/utils/requestContext");

const apply = process.argv.includes("--apply");

async function main() {
  const sfRow = await prisma.steadFastStore.findFirst({
    where: { status: "connected" },
    orderBy: [{ storeId: "asc" }, { id: "asc" }],
  });
  const contextStoreId = sfRow?.storeId ?? 1;

  await runWithStore(contextStoreId, async () => {
    const payments = [];
    for (let page = 1; page <= 100; page += 1) {
      const rows = await getSteadfastPayments(page);
      if (rows.length === 0) break;
      payments.push(...rows);
      if (rows.length < 10) break;
    }

    const ids = payments
      .map((p) => String(p.payment_id ?? p.id ?? "").trim())
      .filter(Boolean);

    const existing = await prisma.payoutSync.findMany({
      where: { paymentId: { in: ids } },
      select: { paymentId: true, detailSyncedAt: true, status: true },
    });
    const byId = new Map(existing.map((r) => [r.paymentId, r]));
    const pending = ids.filter((id) => !byId.get(id)?.detailSyncedAt);

    console.log(
      JSON.stringify({
        mode: apply ? "APPLY" : "DRY-RUN",
        totalPayoutsOnSteadfast: ids.length,
        alreadySynced: ids.length - pending.length,
        toBackfill: pending.length,
        sampleIds: pending.slice(0, 10),
      }, null, 2),
    );

    if (!apply) {
      console.log("Dry-run only. Re-run with --apply to save PayoutParcel rows.");
      return;
    }

    let ok = 0;
    let failed = 0;
    for (const paymentId of pending) {
      try {
        const detail = await syncPayoutDetailAndParcels(paymentId);
        ok += 1;
        console.log(`Synced ${paymentId}: ${detail.parcels.length} parcels`);
      } catch (error) {
        failed += 1;
        console.error(`Failed ${paymentId}: ${error.message}`);
      }
    }
    console.log(JSON.stringify({ ok, failed }));
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
