/**
 * Backfill missing recipientName, recipientPhone, recipientAddress, and codAmount
 * on older CourierBooking rows from WooCommerce orders.
 *
 * Usage:
 *   npm run build
 *   node scripts/backfill-courier-bookings.mjs --dry-run
 *   node scripts/backfill-courier-bookings.mjs --limit=100
 *   node scripts/backfill-courier-bookings.mjs --store=1 --dry-run
 */
import "dotenv/config";
import { prisma } from "../dist/prisma.js";
import { runWithStore } from "../dist/utils/requestContext.js";
import { getOrderById } from "../dist/utils/woocommerce.js";
import { fromPaisa, orderCodCapPaisa } from "../dist/utils/money.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const limitArg = args.find((arg) => arg.startsWith("--limit="));
const storeArg = args.find((arg) => arg.startsWith("--store="));
const limit = limitArg ? Math.max(1, Number(limitArg.split("=")[1]) || 0) : 200;
const storeFilter = storeArg ? Number(storeArg.split("=")[1]) : null;

function normalizeBdPhone(raw) {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.startsWith("880")) digits = digits.slice(3);
  if (digits.length === 10 && digits.startsWith("1")) digits = `0${digits}`;
  return digits;
}

function buildName(order) {
  const billing = order?.billing ?? {};
  const shipping = order?.shipping ?? {};
  const full = [
    billing.first_name || shipping.first_name,
    billing.last_name || shipping.last_name,
  ]
    .filter(Boolean)
    .join(" ")
    .trim();
  return full || billing.company || shipping.company || "Customer";
}

function buildAddress(order) {
  const billing = order?.billing ?? {};
  const shipping = order?.shipping ?? {};
  return [
    shipping.address_1 || billing.address_1,
    shipping.address_2 || billing.address_2,
    shipping.city || billing.city,
    shipping.state || billing.state,
    shipping.postcode || billing.postcode,
    shipping.country || billing.country,
  ]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

async function main() {
  const where = {
    orderId: { not: null },
    ...(Number.isInteger(storeFilter) && storeFilter > 0
      ? { storeId: storeFilter }
      : {}),
    OR: [
      { recipientName: null },
      { recipientName: "" },
      { recipientPhone: null },
      { recipientPhone: "" },
      { recipientAddress: null },
      { recipientAddress: "" },
      { codAmount: null },
    ],
  };

  const bookings = await prisma.courierBooking.findMany({
    where,
    orderBy: { id: "asc" },
    take: limit,
    select: {
      id: true,
      storeId: true,
      orderId: true,
      invoice: true,
      recipientName: true,
      recipientPhone: true,
      recipientAddress: true,
      codAmount: true,
    },
  });

  console.log(
    `[backfill] Found ${bookings.length} booking(s) to inspect${dryRun ? " (DRY RUN)" : ""}.`,
  );

  let updated = 0;
  let skipped = 0;
  let failed = 0;

  for (const booking of bookings) {
    try {
      const order = await runWithStore(
        booking.storeId ?? undefined,
        () => getOrderById(booking.orderId),
      );

      const data = {};
      if (!booking.recipientName?.trim()) {
        const name = buildName(order);
        if (name) data.recipientName = name;
      }
      if (!booking.recipientPhone?.trim()) {
        const phone = normalizeBdPhone(
          order?.billing?.phone || order?.shipping?.phone,
        );
        if (phone) data.recipientPhone = phone;
      }
      if (!booking.recipientAddress?.trim()) {
        const address = buildAddress(order);
        if (address) data.recipientAddress = address;
      }
      if (booking.codAmount === null || booking.codAmount === undefined) {
        data.codAmount = fromPaisa(orderCodCapPaisa(order));
      }

      if (Object.keys(data).length === 0) {
        skipped += 1;
        continue;
      }

      if (dryRun) {
        console.log(
          `[dry-run] booking #${booking.id} (store=${booking.storeId}, order=${booking.orderId}, invoice=${booking.invoice}) ->`,
          JSON.stringify(data),
        );
      } else {
        await prisma.courierBooking.update({
          where: { id: booking.id },
          data,
        });
      }
      updated += 1;
    } catch (error) {
      failed += 1;
      console.error(
        `[error] booking #${booking.id} (store=${booking.storeId}, order=${booking.orderId}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  console.log(
    `[backfill] Done${dryRun ? " (DRY RUN)" : ""}: ${updated} ${dryRun ? "would update" : "updated"}, ${skipped} skipped, ${failed} failed.`,
  );
}

main()
  .catch((error) => {
    console.error("[backfill] Fatal:", error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
