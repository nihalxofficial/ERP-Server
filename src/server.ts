import "dotenv/config";
import app from "./app";
import { runScheduledBackupIfDue } from "./modules/backups/backups.service";
import { reconcileCourierStatuses } from "./modules/courier/courier.service";
import { reconcileWooOrders } from "./modules/orders/orders.service";
import { backfillStoreIds } from "./modules/stores/stores.service";

const port = Number(process.env.PORT) || 5000;

// Pull-based sync (works with or without webhooks). Runs on any long-running
// host (local/vps/docker). Set RECONCILE_INTERVAL_MINUTES=0 to disable.
function startReconcilePoller() {
  const minutes = Number(process.env.RECONCILE_INTERVAL_MINUTES ?? "10");
  if (!Number.isFinite(minutes) || minutes <= 0) return;

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const [steadfast, orders] = await Promise.all([
        reconcileCourierStatuses(30),
        reconcileWooOrders(),
      ]);
      console.log("Reconcile:", { steadfast, orders });
    } catch (error) {
      console.error("Reconcile failed:", error);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(run, minutes * 60 * 1000);
  timer.unref();

  // A short kick-off so a fresh boot syncs without waiting a full interval.
  const kickoff = setTimeout(run, 20_000);
  kickoff.unref();
}

app.listen(port, () => {
  console.log(`ERP server listening on http://localhost:${port}`);

  // Lightweight hourly check for daily/weekly scheduled backups (Localhost / ExonHost).
  const timer = setInterval(() => {
    runScheduledBackupIfDue().catch((err) => {
      console.error("Scheduled backup check failed:", err);
    });
  }, 60 * 60 * 1000);
  timer.unref();

  startReconcilePoller();

  backfillStoreIds().catch((error) => {
    console.error("Store id backfill failed:", error);
  });
});
