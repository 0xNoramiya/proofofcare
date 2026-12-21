// The operator's two daily duties: post the day's beacon and keep the rupiah
// price fresh. Neither gives access to funds.
import { randomBytes } from "node:crypto";
import { fetchUsdIdr, type FxRate } from "./fx.ts";
import { POLICY, rupiahPrice } from "./program.ts";
import {
  TxError,
  careProgramClient,
  fiatAsset,
  oracleClient,
  signAndSubmit,
  simulationError,
} from "./stellar.ts";

type ProgramClient = Awaited<ReturnType<typeof careProgramClient>>;
type OracleClient = Awaited<ReturnType<typeof oracleClient>>;

/** Today's beacon, posting a fresh random one if the operator has not yet. */
export async function ensureBeacon(program: ProgramClient): Promise<{ beacon: Buffer; tx?: string }> {
  const current = (await program.beacon()).result;
  if (current) return { beacon: current };
  const value = randomBytes(32);
  const call = await program.post_beacon({ value });
  if (simulationError(call, program.spec)?.name === "BeaconAlreadyPosted") {
    const posted = (await program.beacon()).result;
    if (posted) return { beacon: posted };
  }
  const { hash } = await signAndSubmit(call, program.spec);
  return { beacon: value, tx: hash };
}

/** The USD/IDR rate to post: `USD_IDR_RATE` if set (labeled manual), else the ECB rate. */
export async function currentRate(): Promise<FxRate> {
  const manual = process.env.USD_IDR_RATE;
  if (manual) {
    const usdIdr = Number(manual);
    return {
      usdIdr,
      date: new Date().toISOString().slice(0, 10),
      source: "manual (USD_IDR_RATE)",
      price: rupiahPrice(usdIdr),
    };
  }
  return fetchUsdIdr();
}

export async function postRate(oracle: OracleClient, rate: FxRate): Promise<string> {
  const { hash } = await signAndSubmit(
    await oracle.set_price({ asset: fiatAsset(POLICY.fiat), price: rate.price }),
    oracle.spec,
  );
  return hash;
}

/** Posts a new rate if the oracle's is older than `maxAgeSeconds`. Returns the tx, if any. */
export async function refreshRateIfOlder(
  oracle: OracleClient,
  maxAgeSeconds: number,
): Promise<{ tx?: string; rate?: FxRate }> {
  const last = (await oracle.lastprice({ asset: fiatAsset(POLICY.fiat) })).result;
  const age = last ? Date.now() / 1000 - Number(last.timestamp) : Infinity;
  if (age < maxAgeSeconds) return {};
  try {
    const rate = await currentRate();
    return { rate, tx: await postRate(oracle, rate) };
  } catch (err) {
    if (err instanceof TxError) throw err;
    // The contract rejects stale prices on its own, so a failed fetch is not fatal here.
    console.warn(`warning: rate refresh skipped: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}
