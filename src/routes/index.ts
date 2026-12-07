import { Router } from "express";
import {
  requireAuth,
  requirePermission,
  requireRole,
} from "../middlewares/auth";
import { logActivity } from "../middlewares/activityLogger";
import accountsRoutes from "../modules/accounts/accounts.routes";
import activityRoutes from "../modules/activity/activity.routes";
import { runCronBackup } from "../modules/backups/backups.controller";
import backupsRoutes from "../modules/backups/backups.routes";
import courierRoutes from "../modules/courier/courier.routes";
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
router.all("/backups/cron", runCronBackup);
router.all("/courier/reconcile", courierController.reconcileCron);

router.use(requireAuth, requireRole("admin", "employee"));
router.use(logActivity);

router.use(
  "/dashboard",
  requirePermission("viewDashboard"),
  dashboardRoutes,
);
router.use("/orders", ordersRoutes);
router.use("/products", productsRoutes);
router.use("/customers", customersRoutes);
router.use("/courier", courierRoutes);
router.use(
  "/accounts",
  requirePermission("viewAccounts"),
  accountsRoutes,
);
router.use("/reports", requirePermission("viewReports"), reportsRoutes);

router.use("/expenses", expensesRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/reminders", requirePermission("manageReminders"), remindersRoutes);
router.use(
  "/settings",
  requirePermission("managePermissions"),
  settingsRoutes,
);
router.use("/stores", requirePermission("manageStore"), storesRoutes);
router.use("/backups", requirePermission("manageBackup"), backupsRoutes);
router.use(
  "/permissions",
  requirePermission("managePermissions"),
  permissionsRoutes,
);
router.use("/uploads", requirePermission("manageProduct"), uploadsRoutes);
router.use("/users", usersRoutes);
router.use("/activity", requirePermission("viewActivity"), activityRoutes);

export default router;
