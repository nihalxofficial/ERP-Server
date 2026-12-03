import * as actions from "../../utils/steadfast-actions";
import * as reads from "../../utils/steadfast";

export const steadfastService = {
  ...reads,
  ...actions,
};