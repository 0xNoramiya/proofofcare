// Program parameters shared by setup, the demo and the server.

export const TOKEN_CODE = "TUSD";
export const TOKEN_DECIMALS = 7;
export const ONE_TUSD = 10n ** BigInt(TOKEN_DECIMALS);
/** 1000 TUSD minted into the program at setup. */
export const PROGRAM_FUNDING = 1000n * ONE_TUSD;
/** Service codes carried in the signed Visit. */
export const SERVICE_TB_VISIT = 1;
/** Treatment outcome codes the contract accepts (WHO TB outcome definitions). */
export const OUTCOME_CURED = 1;
export const OUTCOME_TREATMENT_COMPLETED = 2;

/**
 * The policy every testnet deployment gets. Tariffs are in rupiah and are
 * converted to TUSD at payment time through the fx_oracle.
 *
 * The audit window, audit rate and bonus minimum are set so that one demo run
 * shows every path within minutes. A real program would hold for days, audit
 * a small share and pay the bonus only after a full course of treatment.
 */
export const POLICY = {
  tariffFiat: 50_000n,
  bonusFiat: 100_000n,
  fiat: "IDR",
  /** Seconds. The operator refreshes the ECB rate on each business day. */
  maxPriceAge: 7 * 86_400,
  upfrontBps: 7_000,
  auditRateBps: 5_000,
  /** Seconds. */
  auditWindow: 120,
  minVisitsForBonus: 1,
  /**
   * Caps in TUSD units (7 decimals) on one visit and one bonus, whatever the
   * oracle says: 5 and 10 TUSD, about 1.8 times today's amounts. A price that
   * would pay more fails with PriceOutOfBounds instead of draining the program.
   */
  maxVisitPayout: 50_000_000n,
  maxBonusPayout: 100_000_000n,
} as const;

/** Days until the program ends and the donor can withdraw what is left (PROGRAM_DAYS overrides it). */
export const PROGRAM_DAYS = 365;

/** fx_oracle settings: SEP-40 with a USD base, 14 decimals like Reflector. */
export const ORACLE_BASE = "USD";
export const ORACLE_DECIMALS = 14;
/** The ECB publishes once per business day. */
export const ORACLE_RESOLUTION = 86_400;

export function formatTusd(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const unit = 10n ** BigInt(TOKEN_DECIMALS);
  const fraction = (abs % unit).toString().padStart(TOKEN_DECIMALS, "0").replace(/0+$/, "");
  return `${sign}${abs / unit}${fraction ? `.${fraction}` : ""} ${TOKEN_CODE}`;
}

/** "Rp 50.000", the Indonesian grouping. */
export function formatRupiah(amount: bigint): string {
  return `Rp ${amount.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/**
 * The SEP-40 price of one rupiah in US dollars, scaled by 10^decimals, from a
 * USD/IDR rate (rupiah per dollar). Rounded down.
 */
export function rupiahPrice(usdIdr: number, decimals = ORACLE_DECIMALS): bigint {
  if (!Number.isFinite(usdIdr) || usdIdr <= 0) throw new Error(`invalid USD/IDR rate ${usdIdr}`);
  // Work in integers: the rate has at most a few decimals.
  const [whole = "0", frac = ""] = usdIdr.toString().split(".");
  const rateScaled = BigInt(whole + frac);
  const rateScale = 10n ** BigInt(frac.length);
  return (10n ** BigInt(decimals) * rateScale) / rateScaled;
}

/** The contract's conversion, `fiat * price * 10^tokenDecimals / 10^oracleDecimals`, rounded down. */
export function fiatToToken(
  fiat: bigint,
  price: bigint,
  oracleDecimals = ORACLE_DECIMALS,
  tokenDecimals = TOKEN_DECIMALS,
): bigint {
  return (fiat * price * 10n ** BigInt(tokenDecimals)) / 10n ** BigInt(oracleDecimals);
}

/** Splits a visit's amount the way the contract does. */
export function splitPayout(total: bigint, upfrontBps: number = POLICY.upfrontBps) {
  const upfront = (total * BigInt(upfrontBps)) / 10_000n;
  return { upfront, held: total - upfront };
}

/**
 * Reflector's FX price feed on testnet (SEP-40, base USD, 14 decimals). It has
 * no rupiah, which is why the program ships its own fx_oracle; the demo points
 * a second program at this feed to show the same contract reads either.
 */
export const REFLECTOR_FX_TESTNET = "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W";
