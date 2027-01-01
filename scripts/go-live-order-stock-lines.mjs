/**
 * Go-live script: backfill OrderStockLine rows for open WooCommerce orders
 * WITHOUT changing ErpProductMeta.stock.
 *
 * - Orders already restocked (ScanEvent or ReceivedLog.stockRestored=true) get:
 *     outQty = 0, returnedQty = quantity
 * - Open active orders (processing / on-hold / completed / wcf-main-order) get:
 *     outQty = quantity, returnedQty = 0
 * - Unknown sizes are stored with size = "needs review" and needsReview = true
 *
 * Usage:
 *   npm run build
 *   node scripts/go-live-order-stock-lines.mjs --dry-run
 *   node scripts/go-live-order-stock-lines.mjs --store=1 --dry-run
 *   node scripts/go-live-order-stock-lines.mjs --store=1
 */
import "dotenv/config";
import { prisma } from "../dist/prisma.js";
import { runWithStore } from "../dist/utils/requestContext.js";
import { getOrdersPage } from "../dist/utils/woocommerce.js";
import { resolveAllOrderLineSizes } from "../dist/utils/size-resolver.js";
import { DEDUCT_ORDER_STATUSES, normalizeWooOrderStatus } from "../dist/modules/products/order-stock.js";
import { loadVariationAttributesForOrder } from "../dist/modules/products/order-stock.service.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const storeArg = args.find((arg) => arg.startsWith("--store="));
const maxPagesArg = args.find((arg) => arg.startsWith("--max-pages="));
const storeFilter = storeArg ? Number(storeArg.split("=")[1]) : null;
const maxPages = maxPagesArg ? Math.max(1, Number(maxPagesArg.split("=")[1]) || 10) : 10;

async function processStore(storeId) {
  console.log(`\n[go-live] Store #${storeId}${dryRun ? " (DRY RUN)" : ""}`);

  const sizedRows = await prisma.erpProductMeta.findMany({
    where: { storeId, size: { not: "" } },
    select: { productId: true },
  });
  const sizedProductIds = new Set(sizedRows.map((row) => row.productId));

  let created = 0;
  let skipped = 0;
  let needsReviewCount = 0;

  await runWithStore(storeId, async () => {
    for (let page = 1; page <= maxPages; page += 1) {
      const { orders } = await getOrdersPage({
        page,
        perPage: 100,
        status: "any",
      });
      if (orders.length === 0) break;

      const orderIds = orders.map((order) => order.id);
      const [scanEvents, receivedLogs] = await Promise.all([
        prisma.scanEvent.findMany({
          where: { storeId, orderId: { in: orderIds } },
          select: { orderId: true },
        }),
        prisma.receivedLog.findMany({
          where: { storeId, orderId: { in: orderIds }, stockRestored: true },
          select: { orderId: true },
        }),
      ]);
      const restockedOrderIds = new Set(
        [...scanEvents, ...receivedLogs]
          .map((row) => row.orderId)
          .filter((id) => typeof id === "number"),
      );

      for (const order of orders) {
        const status = normalizeWooOrderStatus(order.status);
        const isRestocked = restockedOrderIds.has(order.id);
        const isActive = DEDUCT_ORDER_STATUSES.has(status);
        if (!isActive && !isRestocked) {
          skipped += 1;
          continue;
        }

        const hasVariation = (order.line_items ?? []).some(
          (item) => (Number(item.variation_id) || 0) > 0,
        );
        const variationAttributesById = hasVariation
          ? await loadVariationAttributesForOrder(order)
          : undefined;
        const lines = resolveAllOrderLineSizes(order, {
          variationAttributesById,
          sizedProductIds,
        }).filter((line) => line.productId > 0 && line.quantity > 0);

        for (const line of lines) {
          const outQty = isRestocked ? 0 : line.quantity;
          const returnedQty = isRestocked ? line.quantity : 0;
          if (line.resolved.needsReview) needsReviewCount += 1;

          if (dryRun) {
            console.log(
              `  [dry-run] order=#${order.id} line=${line.lineItemId} product=${line.productId} size="${line.resolved.size}" outQty=${outQty} returnedQty=${returnedQty}${line.resolved.needsReview ? " [NEEDS REVIEW]" : ""}`,
            );
          } else {
            await prisma.orderStockLine.upsert({
              where: {
                storeId_orderId_lineItemId: {
                  storeId,
                  orderId: order.id,
                  lineItemId: line.lineItemId,
                },
              },
              update: {
                productId: line.productId,
                size: line.resolved.size,
                outQty,
                returnedQty,
                needsReview: line.resolved.needsReview,
              },
              create: {
                storeId,
                orderId: order.id,
                lineItemId: line.lineItemId,
                productId: line.productId,
                size: line.resolved.size,
                outQty,
                returnedQty,
                needsReview: line.resolved.needsReview,
              },
            });
          }
          created += 1;
        }
      }

      if (orders.length < 100) break;
    }
  });

  console.log(
    `[go-live] Store #${storeId} done: ${created} line(s) ${dryRun ? "planned" : "upserted"}, ${skipped} order(s) skipped, ${needsReviewCount} needs-review line(s).`,
  );
}

async function main() {
  const stores = Number.isInteger(storeFilter) && storeFilter > 0
    ? [{ id: storeFilter }]
    : await prisma.store.findMany({
        where: { woocommerce: { some: { status: "connected" } } },
        select: { id: true },
        orderBy: { id: "asc" },
      });

  if (stores.length === 0) {
    console.log("[go-live] No connected stores found.");
    return;
  }

  for (const store of stores) {
    await processStore(store.id);
  }
}

main()
  .catch((error) => {
    console.error("[go-live] Fatal:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
