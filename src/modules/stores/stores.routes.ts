import { Router } from "express";
import { validateBody } from "../../middlewares/validate";
import * as storesController from "./stores.controller";
import {
  createStoreSchema,
  disconnectSchema,
  updateStoreSchema,
} from "./stores.validation";

const router = Router();

router.get("/", storesController.getStores);
router.post(
  "/",
  validateBody(createStoreSchema),
  storesController.createStore,
);
router.patch(
  "/:id",
  validateBody(updateStoreSchema),
  storesController.updateStore,
);
router.delete("/:id", storesController.deleteStore);
router.post("/:id/activate", storesController.activateStore);
router.post("/:id/woocommerce/test", storesController.testWooCommerce);
router.post(
  "/:id/woocommerce/disconnect",
  validateBody(disconnectSchema),
  storesController.disconnectWooCommerce,
);
router.post("/:id/steadfast/test", storesController.testSteadfast);
router.post(
  "/:id/steadfast/disconnect",
  validateBody(disconnectSchema),
  storesController.disconnectSteadfast,
);

export default router;
