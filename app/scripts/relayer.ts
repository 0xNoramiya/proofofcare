// `make relayer`: a self-hosted OpenZeppelin Relayer that pays transaction fees
// on Stellar testnet. Starts it with Docker (relayer/docker-compose.yml), funds
// its account with friendbot, registers its signer and a testnet relayer through
// its API, and writes relayer/.env (mode 0600, gitignored). Safe to run again:
// it keeps the existing keys and skips what is already registered.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { OzRelayerError, RELAYER_ENV_PATH, SPONSORED_MAX_FEE, ozApi } from "../src/ozrelayer.ts";
import { explorerAccount, friendbot, rpcServer } from "../src/stellar.ts";

const COMPOSE_FILE = fileURLToPath(new URL("../../relayer/docker-compose.yml", import.meta.url));
const RELAYER_URL = "http://127.0.0.1:8788";
const RELAYER_ID = "proofofcare-testnet";
const SIGNER_ID = "proofofcare-signer";

function readEnvFile(): Record<string, string> {
  if (!existsSync(RELAYER_ENV_PATH)) return {};
  return Object.fromEntries(
    readFileSync(RELAYER_ENV_PATH, "utf8")
      .split("\n")
      .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map((m) => [m[1], m[2]]),
  );
}

/**
 * Creates a resource unless it is already there. Redis keeps it across restarts,
 * and the relayer answers a duplicate signer with a plain HTTP 500.
 */
async function ensure(what: string, create: () => Promise<unknown>, get: () => Promise<unknown>): Promise<void> {
  const found = await get().then(
    () => true,
    (err: unknown) => {
      if (err instanceof OzRelayerError && err.status === 404) return false;
      throw err;
    },
  );
  if (!found) await create();
  console.log(`    ${what}: ${found ? "already registered" : "registered"}`);
}

async function main(): Promise<void> {
  console.log("== OpenZeppelin Relayer for fee sponsorship (Stellar testnet) ==\n");
  const previous = readEnvFile();
  const keypair = previous.OZ_RELAYER_SECRET ? Keypair.fromSecret(previous.OZ_RELAYER_SECRET) : Keypair.random();
  const env = {
    OZ_RELAYER_URL: RELAYER_URL,
    OZ_RELAYER_ID: RELAYER_ID,
    OZ_RELAYER_ACCOUNT: keypair.publicKey(),
    OZ_RELAYER_SECRET: keypair.secret(),
    OZ_RELAYER_API_KEY: previous.OZ_RELAYER_API_KEY ?? randomBytes(24).toString("hex"),
    OZ_RELAYER_STORAGE_KEY: previous.OZ_RELAYER_STORAGE_KEY ?? randomBytes(32).toString("base64"),
  };
  writeFileSync(
    RELAYER_ENV_PATH,
    `# Written by make relayer. Testnet only. Do not commit.\n${Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n")}\n`,
    { mode: 0o600 },
  );
  chmodSync(RELAYER_ENV_PATH, 0o600);

  console.log("[1/4] Starting the relayer and Redis (docker compose)");
  execFileSync("docker", ["compose", "--env-file", RELAYER_ENV_PATH, "-f", COMPOSE_FILE, "up", "-d"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; ; i++) {
    const ok = await fetch(`${RELAYER_URL}/api/v1/health`).then((r) => r.ok).catch(() => false);
    if (ok) break;
    if (i >= 60) throw new Error(`the relayer did not answer on ${RELAYER_URL} within 60 s (docker compose logs relayer)`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  console.log("[2/4] Funding the relayer's fee account (friendbot)");
  await friendbot(rpcServer(), keypair.publicKey());
  console.log(`    account   ${keypair.publicKey()}`);

  console.log("[3/4] Registering the signer and the testnet relayer");
  const api = { url: RELAYER_URL, apiKey: env.OZ_RELAYER_API_KEY };
  await ensure(
    "signer",
    () =>
      ozApi(api, "POST", "/signers", {
        id: SIGNER_ID,
        type: "plain",
        config: { key: Buffer.from(keypair.rawSecretKey()).toString("hex") },
      }),
    () => ozApi(api, "GET", `/signers/${SIGNER_ID}`),
  );
  await ensure(
    "relayer",
    () =>
      ozApi(api, "POST", "/relayers", {
        id: RELAYER_ID,
        name: "Proof of Care fee sponsor",
        network: "testnet",
        network_type: "stellar",
        paused: false,
        signer_id: SIGNER_ID,
        policies: { fee_payment_strategy: "relayer", max_fee: SPONSORED_MAX_FEE, min_balance: 10_000_000 },
      }),
    () => ozApi(api, "GET", `/relayers/${RELAYER_ID}`),
  );

  console.log("[4/4] Checking the relayer's address");
  const relayer = await ozApi<{ address: string }>(api, "GET", `/relayers/${RELAYER_ID}`);
  if (relayer.address !== keypair.publicKey()) {
    throw new Error(`relayer address ${relayer.address} differs from its key ${keypair.publicKey()}`);
  }
  console.log(`    relayer   ${RELAYER_ID} at ${RELAYER_URL}, pays from ${relayer.address}`);
  console.log(`    ${explorerAccount(relayer.address)}`);
  console.log("\nWrote relayer/.env. `make demo` and `make dev` now send fees through this relayer.");
}

main().catch((err: unknown) => {
  console.error(`\nRELAYER SETUP FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
