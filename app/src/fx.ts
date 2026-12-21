// USD/IDR reference rate for the fx_oracle: the European Central Bank's daily
// rate, read through the Frankfurter API (https://frankfurter.dev, no key).
import { rupiahPrice } from "./program.ts";

export const FX_SOURCE_URL = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR";

export interface FxRate {
  /** Rupiah per US dollar. */
  usdIdr: number;
  /** The ECB publication date of the rate. */
  date: string;
  source: string;
  /** SEP-40 price of one rupiah in dollars, 14 decimals. */
  price: bigint;
}

export async function fetchUsdIdr(): Promise<FxRate> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(FX_SOURCE_URL, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { base?: string; date?: string; rates?: { IDR?: number } };
      const usdIdr = body.rates?.IDR;
      if (body.base !== "USD" || typeof usdIdr !== "number" || typeof body.date !== "string") {
        throw new Error("unexpected response shape");
      }
      return { usdIdr, date: body.date, source: "ECB via frankfurter.dev", price: rupiahPrice(usdIdr) };
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
  throw new Error(
    `could not fetch the USD/IDR rate from ${FX_SOURCE_URL}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}
