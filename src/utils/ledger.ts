export interface CashLedgerInput {
  payoutReceivedPaisa: number;
  walletReceivedPaisa: number;
  refundsPaisa: number;
  deliveredCostPaisa: number;
  otherExpensesPaisa: number;
}

export function computeCashProfit(input: CashLedgerInput): number {
  return (
    input.payoutReceivedPaisa +
    input.walletReceivedPaisa -
    input.refundsPaisa -
    input.deliveredCostPaisa -
    input.otherExpensesPaisa
  );
}
