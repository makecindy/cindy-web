import { asRecord } from './record';

/** The gateway whose prices a computer passes on. Other sources bill in their own ways. */
export const PRICED_PROVIDER_ID = 'xd';

/** US dollars per million tokens, before `discount`. */
export interface ModelPrice {
  input: number;
  output: number;
  discount?: number;
}

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** `maker:usage:model-pricing`: only what the computer named in full is a price. */
export function parseModelPrices(raw: unknown): Record<string, ModelPrice> {
  const prices: Record<string, ModelPrice> = {};
  for (const [modelId, value] of Object.entries(asRecord(raw) ?? {})) {
    const quote = asRecord(value);
    if (!isAmount(quote?.inputUsdPerMtok) || !isAmount(quote.outputUsdPerMtok)) continue;
    const discount = quote.costDiscount;
    prices[modelId] = {
      input: quote.inputUsdPerMtok,
      output: quote.outputUsdPerMtok,
      ...(isAmount(discount) && discount > 0 && discount <= 1 ? { discount } : {}),
    };
  }
  return prices;
}
