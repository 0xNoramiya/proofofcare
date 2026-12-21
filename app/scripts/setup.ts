// `make setup`: fresh keys, fresh contracts, every time (testnet resets periodically).
//
//  1. generate admin, relayer, issuer and two kader accounts; fund them with friendbot
//  2. create the kaders' TUSD trustlines (explicitly, no auto-creation)
//  3. deploy the TUSD Stellar Asset Contract
//  4. build care_program and deploy it with its constructor arguments
//  5. mint 1000 TUSD to the program contract
//  6. register both kaders
//  7. write .env (secrets) and deployments/testnet.json (public values)
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Address, Asset, Keypair, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ROOT,
  WASM_PATH,
  loadEnv,
  settings,
  writeDeployment,
  writeSecrets,
  type Deployment,
} from "../src/config.ts";
import {
  TESTNET,
  careProgramClient,
  contractIdFromReturn,
  explorerContract,
  explorerTx,
  friendbot,
  rpcServer,
  signAndSubmit,
  submitOperation,
  tokenClient,
} from "../src/stellar.ts";
import { sha256, toHex } from "../src/webauthn.ts";

export const TOKEN_CODE = "TUSD";
export const TOKEN_DECIMALS = 7;
/** 3 TUSD per visit. */
export const TARIFF = 30_000_000n;
/** 1000 TUSD in the program. */
export const PROGRAM_FUNDING = 10_000_000_000n;

export function formatTusd(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const whole = abs / 10n ** BigInt(TOKEN_DECIMALS);
  const frac = (abs % 10n ** BigInt(TOKEN_DECIMALS)).toString().padStart(TOKEN_DECIMALS, "0");
  const trimmed = frac.replace(/0+$/, "");
  return `${sign}${whole}${trimmed ? `.${trimmed}` : ""} ${TOKEN_CODE}`;
}

type Log = (line: string) => void;

/** Runs `stellar contract build`; prints its output only if it fails. */
export function buildContract(): void {
  try {
    execFileSync("stellar", ["contract", "build"], { cwd: ROOT, stdio: "pipe" });
  } catch (err) {
    const out = err as { stdout?: Buffer; stderr?: Buffer };
    process.stderr.write(out.stdout ?? "");
    process.stderr.write(out.stderr ?? "");
    throw new Error("`stellar contract build` failed (is the Stellar CLI installed? run `make check`)");
  }
}

export async function runSetup(log: Log = console.log): Promise<Deployment> {
  loadEnv();
  const { rpId, origin } = settings();
  const server = rpcServer();
  const transactions: Record<string, string> = {};
  const record = (name: string, hash: string) => {
    transactions[name] = hash;
    log(`    tx ${hash}`);
  };

  log("[1/7] Generating and funding accounts (friendbot)");
  const keys = {
    admin: Keypair.random(),
    relayer: Keypair.random(),
    issuer: Keypair.random(),
    kader: Keypair.random(),
    kader2: Keypair.random(),
  };
  await Promise.all(Object.values(keys).map((k) => friendbot(server, k.publicKey())));
  for (const [role, k] of Object.entries(keys)) log(`    ${role.padEnd(8)} ${k.publicKey()}`);

  const asset = new Asset(TOKEN_CODE, keys.issuer.publicKey());

  log(`[2/7] Creating ${TOKEN_CODE} trustlines for both kaders`);
  for (const role of ["kader", "kader2"] as const) {
    const out = await submitOperation(server, keys[role], Operation.changeTrust({ asset }), {
      soroban: false,
    });
    record(`trustline_${role}`, out.hash);
  }

  log(`[3/7] Deploying the ${TOKEN_CODE} Stellar Asset Contract`);
  const sac = await submitOperation(
    server,
    keys.issuer,
    Operation.createStellarAssetContract({ asset }),
    { soroban: true },
  );
  record("deploy_token", sac.hash);
  const tokenId = contractIdFromReturn(sac.returnValue);
  if (tokenId !== asset.contractId(TESTNET.networkPassphrase)) {
    throw new Error(`SAC address mismatch: ${tokenId}`);
  }
  log(`    token    ${tokenId}`);

  log("[4/7] Building and deploying care_program");
  buildContract();
  const wasm = readFileSync(WASM_PATH);
  const upload = await submitOperation(server, keys.admin, Operation.uploadContractWasm({ wasm }), {
    soroban: true,
  });
  record("upload_wasm", upload.hash);
  const wasmHash = upload.returnValue?.type === "scvBytes" ? upload.returnValue.bytes.value : undefined;
  if (!wasmHash || toHex(wasmHash) !== toHex(sha256(wasm))) {
    throw new Error("uploaded Wasm hash does not match the local build");
  }
  const rpIdHash = sha256(rpId);
  const deploy = await submitOperation(
    server,
    keys.admin,
    Operation.createCustomContract({
      address: new Address(keys.admin.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs: [
        new Address(keys.admin.publicKey()).toScVal(),
        new Address(tokenId).toScVal(),
        xdr.ScVal.scvBytes(Buffer.from(rpIdHash)),
        nativeToScVal(TARIFF, { type: "i128" }),
      ],
    }),
    { soroban: true },
  );
  record("deploy_care_program", deploy.hash);
  const contractId = contractIdFromReturn(deploy.returnValue);
  log(`    program  ${contractId}`);
  log(`    rp_id    ${rpId} (sha256 ${toHex(rpIdHash)})`);

  log(`[5/7] Minting ${formatTusd(PROGRAM_FUNDING)} to the program`);
  const issuerToken = await tokenClient(tokenId, keys.issuer);
  const mint = await signAndSubmit(await issuerToken.mint({ to: contractId, amount: PROGRAM_FUNDING }));
  record("fund_program", mint.hash);

  log("[6/7] Registering kaders");
  const program = await careProgramClient(contractId, keys.admin);
  for (const role of ["kader", "kader2"] as const) {
    const out = await signAndSubmit(
      await program.register_kader({ kader: keys[role].publicKey() }),
      program.spec,
    );
    record(`register_${role}`, out.hash);
  }

  log("[7/7] Writing .env (secrets) and deployments/testnet.json (public)");
  writeSecrets({
    ADMIN_SECRET: keys.admin.secret(),
    RELAYER_SECRET: keys.relayer.secret(),
    ISSUER_SECRET: keys.issuer.secret(),
    KADER_SECRET: keys.kader.secret(),
    KADER2_SECRET: keys.kader2.secret(),
  });
  const deployment: Deployment = {
    network: "testnet",
    rpcUrl: TESTNET.rpcUrl,
    networkPassphrase: TESTNET.networkPassphrase,
    explorer: TESTNET.explorer,
    deployedAt: new Date().toISOString(),
    rpId,
    origin,
    accounts: {
      admin: keys.admin.publicKey(),
      relayer: keys.relayer.publicKey(),
      issuer: keys.issuer.publicKey(),
      kader: keys.kader.publicKey(),
      kader2: keys.kader2.publicKey(),
    },
    token: {
      code: TOKEN_CODE,
      issuer: keys.issuer.publicKey(),
      contractId: tokenId,
      decimals: TOKEN_DECIMALS,
    },
    careProgram: {
      contractId,
      wasmHash: toHex(wasmHash),
      tariff: TARIFF.toString(),
      rpIdHash: toHex(rpIdHash),
    },
    transactions,
  };
  writeDeployment(deployment);
  log(`    ${explorerContract(contractId)}`);
  log(`    last tx ${explorerTx(transactions.register_kader2!)}`);
  return deployment;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  runSetup().then(
    () => console.log("Setup complete."),
    (err: unknown) => {
      console.error(`Setup failed: ${err instanceof Error ? err.message : String(err)}`);
      if (err instanceof Error && "hash" in err && err.hash) console.error(`  tx ${String(err.hash)}`);
      process.exit(1);
    },
  );
}
