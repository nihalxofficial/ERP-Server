import { Router } from "express";
import {
  requireAuth,
  requirePermission,
  requireRole,
  type AuthenticatedRequest,
} from "../middlewares/auth";
import { logActivity } from "../middlewares/activityLogger";
import {
  authFailureLimiter,
  cronLimiter,
  userApiLimiter,
} from "../middlewares/rateLimiters";
import { runWithStore } from "../utils/requestContext";
import { listAccessibleWooStores } from "../modules/stores/stores.service";
import * as storesController from "../modules/stores/stores.controller";
import accountsRoutes from "../modules/accounts/accounts.routes";
import activityRoutes from "../modules/activity/activity.routes";
import { runCronBackup } from "../modules/backups/backups.controller";
import backupsRoutes from "../modules/backups/backups.routes";
import courierRoutes from "../modules/courier/courier.routes";
import notificationsRoutes from "../modules/notifications/notifications.routes";
import scansRoutes from "../modules/scans/scans.routes";
import * as courierController from "../modules/courier/courier.controller";
import customersRoutes from "../modules/customers/customers.routes";
import dashboardRoutes from "../modules/dashboard/dashboard.routes";
import expensesRoutes from "../modules/expenses/expenses.routes";
import inventoryRoutes from "../modules/inventory/inventory.routes";
import ordersRoutes from "../modules/orders/orders.routes";
import productsRoutes from "../modules/products/products.routes";
import remindersRoutes from "../modules/reminders/reminders.routes";
import reportsRoutes from "../modules/reports/reports.routes";
import permissionsRoutes from "../modules/permissions/permissions.routes";
import settingsRoutes from "../modules/settings/settings.routes";
import storesRoutes from "../modules/stores/stores.routes";
import uploadsRoutes from "../modules/uploads/uploads.routes";
import usersRoutes from "../modules/users/users.routes";
import webhooksRoutes from "../modules/webhooks/webhooks.routes";

const router = Router();

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "OK" });
});

// Signature-verified by the webhook controller; no user session is involved.
router.use("/webhooks", webhooksRoutes);
// Secret-verified by backup cron controller for Vercel/cPanel scheduled runs.
router.all("/backups/cron", cronLimiter, runCronBackup);
router.all("/courier/reconcile", cronLimiter, courierController.reconcileCron);

router.use(authFailureLimiter, requireAuth, userApiLimiter, requireRole("admin", "employee"));

// Always let the store selector fetch options even when a header is stale.
router.get("/stores/woo-options", storesController.listWooOptions);

// Resolve the selected WooCommerce store for this request (cookie -> header).
// Fail closed on unauthorized explicit headers or non-admins with no store so
// reads AND mutations can never silently hit the wrong store.
const STORE_FREE_PREFIXES = [
  "/notifications",
  "/scans",
  "/stores",
  "/backups",
  "/permissions",
  "/users",
  "/activity",
  "/settings",
];

router.use(async (req, res, next) => {
  const raw = req.header("x-woo-store");
  const parsed = raw ? Number(raw) : NaN;
  const requested = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  const user = (req as AuthenticatedRequest).user;
  const path = req.path || "/";
  const isStoreFree = STORE_FREE_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );

  let effective = requested;
  if (user) {
    try {
      const options = await listAccessibleWooStores(user.id, user.role);
      if (requested) {
        const allowed = options.some((store) => store.id === requested);
        if (!allowed && !isStoreFree) {
          res.status(403).json({
            success: false,
            error: "You do not have access to the selected store.",
          });
          return;
        }
        effective = allowed ? requested : undefined;
      } else {
        effective = options[0]?.id;
      }
      if (!effective && user.role !== "admin" && !isStoreFree) {
        res.status(403).json({
          success: false,
          error: "No store is assigned to your account. Contact an administrator.",
        });
        return;
      }
    } catch {
      // Fail closed for non-admins: never fall back to an unverified store.
      if (user.role !== "admin") {
        res.status(403).json({
          success: false,
          error: "Store access could not be verified.",
        });
        return;
      }
      effective = requested;
    }
  }

  runWithStore(effective, next, user?.role);
});

router.use(logActivity);

router.use("/dashboard", dashboardRoutes);
router.use("/orders", ordersRoutes);
router.use("/products", productsRoutes);
router.use("/customers", customersRoutes);
router.use("/courier", courierRoutes);
router.use("/notifications", notificationsRoutes);
router.use("/scans", scansRoutes);
router.use(
  "/accounts",
  requirePermission("viewAccounts"),
  accountsRoutes,
);
router.use("/reports", requirePermission("viewReports"), reportsRoutes);

router.use("/expenses", expensesRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/reminders", requirePermission("manageReminders"), remindersRoutes);
router.use("/settings", settingsRoutes);
router.use("/stores", requireRole("admin"), storesRoutes);
router.use("/backups", requireRole("admin"), backupsRoutes);
router.use("/permissions", requireRole("admin"), permissionsRoutes);
router.use("/uploads", requirePermission("manageProduct"), uploadsRoutes);
router.use("/users", usersRoutes);
router.use("/activity", requireRole("admin"), activityRoutes);

export default router;
