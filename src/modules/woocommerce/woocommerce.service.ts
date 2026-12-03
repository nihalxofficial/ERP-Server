import * as orderMutations from "../../utils/woo-orders";
import * as productMutations from "../../utils/woo-products";
import * as reads from "../../utils/woocommerce";

export const woocommerceService = {
  ...reads,
  ...orderMutations,
  ...productMutations,
};