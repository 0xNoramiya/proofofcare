// Program parameters shared by setup, the demo and the server.

export const TOKEN_CODE = "TUSD";
export const TOKEN_DECIMALS = 7;
/** 3 TUSD per visit, in stroops. */
export const TARIFF = 30_000_000n;
/** 1000 TUSD minted into the program at setup. */
export const PROGRAM_FUNDING = 10_000_000_000n;
/** Service codes carried in the signed Visit. */
export const SERVICE_TB_VISIT = 1;

export function formatTusd(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const unit = 10n ** BigInt(TOKEN_DECIMALS);
  const fraction = (abs % unit).toString().padStart(TOKEN_DECIMALS, "0").replace(/0+$/, "");
  return `${sign}${abs / unit}${fraction ? `.${fraction}` : ""} ${TOKEN_CODE}`;
}
