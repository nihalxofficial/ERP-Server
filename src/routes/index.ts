import { Router } from "express";
import accountsRoutes from "../modules/accounts/accounts.routes";
import activityRoutes from "../modules/activity/activity.routes";
import courierRoutes from "../modules/courier/courier.routes";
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
import uploadsRoutes from "../modules/uploads/uploads.routes";
import usersRoutes from "../modules/users/users.routes";

import webhooksRoutes from "../modules/webhooks/webhooks.routes";

const router = Router();

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "OK" });
});

router.use("/dashboard", dashboardRoutes);
router.use("/orders", ordersRoutes);
router.use("/products", productsRoutes);
router.use("/customers", customersRoutes);
router.use("/courier", courierRoutes);
router.use("/accounts", accountsRoutes);
router.use("/reports", reportsRoutes);
router.use("/webhooks", webhooksRoutes);

// PostgreSQL-backed modules (ready for DB connection)
router.use("/expenses", expensesRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/reminders", remindersRoutes);
router.use("/settings", settingsRoutes);
router.use("/permissions", permissionsRoutes);
router.use("/uploads", uploadsRoutes);
router.use("/users", usersRoutes);

router.use("/activity", activityRoutes);

export default router;
