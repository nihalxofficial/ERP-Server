import { Router } from "express";
import steadfastRoutes from "../modules/steadfast/steadfast.route";
import woocommerceRoutes from "../modules/woocommerce/woocommerce.route";

const routes = Router();

routes.get("/health", (_req, res) => {
  res.json({ success: true, status: "ok" });
});

routes.use("/woocommerce", woocommerceRoutes);
routes.use("/steadfast", steadfastRoutes);

export default routes;