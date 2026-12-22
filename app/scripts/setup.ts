// `make setup`: fresh keys, fresh contracts, every time (testnet resets periodically).
//
//  1. generate admin, operator, relayer, issuer, two kaders, an auditor, a
//     clinician and the donor; fund them with friendbot; generate the
//     enrollment desk key
//  2. create the kaders' and the donor's TUSD trustlines (explicitly, no auto-creation)
//  3. deploy the TUSD Stellar Asset Contract
//  4. build the contracts and upload their Wasm
//  5. deploy fx_oracle and post the USD/IDR rate
//  6. deploy the program's admin smart account, care_program with its policy,
//     and the account's enrollment desk rule
//  7. mint 1000 TUSD to the program contract (PROGRAM_TUSD overrides the amount)
//  8. register both kaders, the auditor and the clinician; post today's beacon
//  9. write .env (secrets) and deployments/testnet.json (public values), or
//     .env.hosted and deployments/hosted.json with DEPLOYMENT=hosted
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";
import { Address, Asset, Keypair, Operation, contract, rpc } from "@stellar/stellar-sdk";
import {
  ALLOWLIST_WASM_PATH,
  CARD_ACCOUNT_WASM_PATH,
  DEPLOYMENT_PATH,
  ENV_PATH,
  ORACLE_WASM_PATH,
  PATIENT_ACCOUNT_WASM_PATH,
  ROOT,
  WASM_PATH,
  loadEnv,
  positiveFromEnv,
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
  oracleClient,
  rpcServer,
  signAndSubmit,
  submit,
  submitOperation,
  tokenClient,
} from "../src/stellar.ts";
import { currentRate, ensureBeacon, postRate } from "../src/operator.ts";
import {
  ORACLE_BASE,
  ORACLE_DECIMALS,
  ONE_TUSD,
  ORACLE_RESOLUTION,
  POLICY,
  PROGRAM_DAYS,
  PROGRAM_FUNDING,
  TOKEN_CODE,
  TOKEN_DECIMALS,
  formatRupiah,
  formatTusd,
} from "../src/program.ts";
import {
  DEFAULT_RULE,
  SMART_ACCOUNT,
  addAllowlistRule,
  callAsAccount,
  deployAllowlistPolicy,
  deploySmartAccount,
  ed25519Signer,
} from "../src/smartaccount.ts";
import { sha256, toHex } from "../src/webauthn.ts";

/** What the enrollment desk key may call on the program, and for how long (DESK_DAYS overrides the 30 days). */
export const ENROLLMENT_DESK = {
  name: "Enrollment desk",
  functions: ["enroll", "enroll_account"],
  validLedgers: 17_280 * 30,
} as const;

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

/** Uploads a Wasm and checks the network stored exactly the local bytes. */
export async function uploadWasm(server: rpc.Server, source: Keypair, wasm: Buffer) {
  const upload = await submitOperation(server, source, Operation.uploadContractWasm({ wasm }), {
    soroban: true,
  });
  const hash = upload.returnValue?.type === "scvBytes" ? upload.returnValue.bytes.value : undefined;
  if (!hash || toHex(hash) !== toHex(sha256(wasm))) {
    throw new Error("uploaded Wasm hash does not match the local build");
  }
  return { tx: upload.hash, wasmHash: Buffer.from(hash) };
}

/** Deploys an instance of uploaded Wasm, encoding constructor arguments from the Wasm's own spec. */
export async function deployContract(
  server: rpc.Server,
  source: Keypair,
  wasm: Buffer,
  wasmHash: Buffer,
  args: Record<string, unknown>,
): Promise<{ tx: string; contractId: string }> {
  const spec = contract.Spec.fromWasm(wasm);
  const out = await submitOperation(
    server,
    source,
    Operation.createCustomContract({
      address: new Address(source.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      // A contract without a constructor has no such entry in its spec.
      constructorArgs: Object.keys(args).length > 0 ? spec.funcArgsToScVals("__constructor", args) : [],
    }),
    { soroban: true },
  );
  return { tx: out.hash, contractId: contractIdFromReturn(out.returnValue) };
}

/**
 * The care_program policy in the shape its constructor takes. After `endsAt`
 * (seconds since 1970) `donor` can withdraw what the program did not spend.
 */
export function policyArg(
  closing: { donor: string; endsAt: number },
  overrides: Partial<Record<keyof typeof POLICY, unknown>> = {},
) {
  const p = { ...POLICY, ...overrides } as typeof POLICY;
  return {
    tariff_fiat: p.tariffFiat,
    bonus_fiat: p.bonusFiat,
    fiat: p.fiat,
    max_price_age: BigInt(p.maxPriceAge),
    upfront_bps: p.upfrontBps,
    audit_rate_bps: p.auditRateBps,
    audit_window: BigInt(p.auditWindow),
    min_visits_for_bonus: p.minVisitsForBonus,
    max_visit_payout: p.maxVisitPayout,
    max_bonus_payout: p.maxBonusPayout,
    donor: closing.donor,
    ends_at: BigInt(closing.endsAt),
  };
}

/** A program end date `days` from now, in seconds since 1970. */
export const endsInDays = (days: number) => Math.floor(Date.now() / 1000) + days * 86_400;

export async function runSetup(log: Log = console.log): Promise<Deployment> {
  loadEnv();
  const { rpId, origin } = settings();
  const funding = BigInt(positiveFromEnv("PROGRAM_TUSD", Number(PROGRAM_FUNDING / ONE_TUSD))) * ONE_TUSD;
  const deskLedgers = 17_280 * positiveFromEnv("DESK_DAYS", ENROLLMENT_DESK.validLedgers / 17_280);
  const endsAt = endsInDays(positiveFromEnv("PROGRAM_DAYS", PROGRAM_DAYS));
  const server = rpcServer();
  const transactions: Record<string, string> = {};
  const record = (name: string, hash: string) => {
    transactions[name] = hash;
    log(`    tx ${hash}`);
  };

  log("[1/9] Generating and funding accounts (friendbot)");
  const keys = {
    admin: Keypair.random(),
    operator: Keypair.random(),
    relayer: Keypair.random(),
    issuer: Keypair.random(),
    kader: Keypair.random(),
    kader2: Keypair.random(),
    auditor: Keypair.random(),
    clinician: Keypair.random(),
    donor: Keypair.random(),
  };
  await Promise.all(Object.values(keys).map((k) => friendbot(server, k.publicKey())));
  for (const [role, k] of Object.entries(keys)) log(`    ${role.padEnd(9)} ${k.publicKey()}`);
  // An Ed25519 signer of the admin account's desk rule. It holds no XLM and
  // never sends a transaction itself.
  const enroller = Keypair.random();
  log(`    enroller  ${enroller.publicKey()} (Ed25519 signer, not funded)`);

  const asset = new Asset(TOKEN_CODE, keys.issuer.publicKey());

  log(`[2/9] Creating ${TOKEN_CODE} trustlines for both kaders and the donor`);
  for (const role of ["kader", "kader2", "donor"] as const) {
    const out = await submitOperation(server, keys[role], Operation.changeTrust({ asset }), {
      soroban: false,
    });
    record(`trustline_${role}`, out.hash);
  }

  log(`[3/9] Deploying the ${TOKEN_CODE} Stellar Asset Contract`);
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
  log(`    token     ${tokenId}`);

  log("[4/9] Building the contracts, uploading their Wasm");
  buildContract();
  const programWasm = readFileSync(WASM_PATH);
  const oracleWasm = readFileSync(ORACLE_WASM_PATH);
  const programUpload = await uploadWasm(server, keys.admin, programWasm);
  record("upload_wasm", programUpload.tx);
  const oracleUpload = await uploadWasm(server, keys.admin, oracleWasm);
  record("upload_oracle_wasm", oracleUpload.tx);
  const cardAccountUpload = await uploadWasm(server, keys.admin, readFileSync(CARD_ACCOUNT_WASM_PATH));
  record("upload_card_account_wasm", cardAccountUpload.tx);
  const patientAccountUpload = await uploadWasm(server, keys.admin, readFileSync(PATIENT_ACCOUNT_WASM_PATH));
  record("upload_patient_account_wasm", patientAccountUpload.tx);
  const allowlistUpload = await uploadWasm(server, keys.admin, readFileSync(ALLOWLIST_WASM_PATH));
  record("upload_function_allowlist_wasm", allowlistUpload.tx);

  log("[5/9] Deploying fx_oracle and posting the USD/IDR rate");
  const oracleDeploy = await deployContract(server, keys.admin, oracleWasm, oracleUpload.wasmHash, {
    publisher: keys.operator.publicKey(),
    base: { tag: "Other", values: [ORACLE_BASE] },
    decimals: ORACLE_DECIMALS,
    resolution: ORACLE_RESOLUTION,
  });
  record("deploy_fx_oracle", oracleDeploy.tx);
  const oracleId = oracleDeploy.contractId;
  log(`    oracle    ${oracleId}`);
  const rate = await currentRate();
  const oracle = await oracleClient(oracleId, keys.operator);
  const rateTx = await postRate(oracle, rate);
  record("post_rate", rateTx);
  log(`    rate      1 USD = ${rate.usdIdr} IDR (${rate.source}, ${rate.date})`);

  log("[6/9] Deploying the program's admin account (OpenZeppelin smart account) and care_program");
  const holder = ed25519Signer(keys.admin);
  const desk = ed25519Signer(enroller);
  const adminAccount = await deploySmartAccount(server, keys.admin, [holder]);
  record("deploy_admin_account", adminAccount.tx);
  log(`    admin     ${adminAccount.contractId} (default rule: the admin key)`);
  const rpIdHash = sha256(rpId);
  const programDeploy = await deployContract(server, keys.admin, programWasm, programUpload.wasmHash, {
    admin: adminAccount.contractId,
    operator: keys.operator.publicKey(),
    token: tokenId,
    oracle: oracleId,
    rp_id_hash: Buffer.from(rpIdHash),
    policy: policyArg({ donor: keys.donor.publicKey(), endsAt }),
  });
  record("deploy_care_program", programDeploy.tx);
  const contractId = programDeploy.contractId;
  log(`    program   ${contractId}`);
  log(`    rp_id     ${rpId} (sha256 ${toHex(rpIdHash)})`);
  log(
    `    policy    ${formatRupiah(POLICY.tariffFiat)} per visit, ${POLICY.upfrontBps / 100}% at once, ` +
      `${POLICY.auditRateBps / 100}% audited, ${POLICY.auditWindow} s window, ${formatRupiah(POLICY.bonusFiat)} bonus`,
  );
  log(`    caps      ${formatTusd(POLICY.maxVisitPayout)} per visit, ${formatTusd(POLICY.maxBonusPayout)} per bonus`);
  log(`    ends      ${new Date(endsAt * 1000).toISOString().slice(0, 10)}, then the donor can withdraw unspent funds`);
  const allowlist = await deployAllowlistPolicy(server, keys.admin, allowlistUpload.wasmHash);
  record("deploy_function_allowlist", allowlist.tx);
  const validUntil = (await server.getLatestLedger()).sequence + deskLedgers;
  const deskRule = await addAllowlistRule(
    server,
    keys.admin,
    adminAccount.contractId,
    [holder],
    { ...ENROLLMENT_DESK, contract: contractId, validUntil, signers: [desk], policy: allowlist.contractId },
    (tx) => submit(server, tx),
  );
  record("add_enrollment_desk_rule", deskRule.tx);
  log(
    `    rule ${deskRule.ruleId}    ${ENROLLMENT_DESK.name}: the enroller key may call ${ENROLLMENT_DESK.functions.join(", ")} ` +
      `until ledger ${validUntil} (function_allowlist ${allowlist.contractId})`,
  );

  log(`[7/9] Minting ${formatTusd(funding)} to the program`);
  const issuerToken = await tokenClient(tokenId, keys.issuer);
  const mint = await signAndSubmit(await issuerToken.mint({ to: contractId, amount: funding }));
  record("fund_program", mint.hash);

  log("[8/9] Registering kaders, auditor and clinician; posting today's beacon");
  const program = await careProgramClient(contractId, keys.admin);
  // The admin is the smart account: the admin key signs under the default rule.
  const asHolder = async (method: string, role: keyof typeof keys, arg: string) => {
    const tx = await callAsAccount(
      server,
      keys.admin,
      { contractId, method, args: program.spec.funcArgsToScVals(method, { [arg]: keys[role].publicKey() }) },
      adminAccount.contractId,
      [holder],
      [DEFAULT_RULE],
    );
    record(`register_${role}`, (await submit(server, tx)).hash);
  };
  await asHolder("register_kader", "kader", "kader");
  await asHolder("register_kader", "kader2", "kader");
  await asHolder("register_auditor", "auditor", "auditor");
  await asHolder("register_clinician", "clinician", "clinician");
  const beacon = await ensureBeacon(await careProgramClient(contractId, keys.operator));
  if (beacon.tx) record("post_beacon", beacon.tx);
  const quote = (await program.quote()).result.unwrap();
  log(`    quote     ${formatRupiah(POLICY.tariffFiat)} = ${formatTusd(quote)} at today's rate`);

  log(`[9/9] Writing ${relative(ROOT, ENV_PATH)} (secrets) and ${relative(ROOT, DEPLOYMENT_PATH)} (public)`);
  writeSecrets({
    ADMIN_SECRET: keys.admin.secret(),
    OPERATOR_SECRET: keys.operator.secret(),
    RELAYER_SECRET: keys.relayer.secret(),
    ISSUER_SECRET: keys.issuer.secret(),
    KADER_SECRET: keys.kader.secret(),
    KADER2_SECRET: keys.kader2.secret(),
    AUDITOR_SECRET: keys.auditor.secret(),
    CLINICIAN_SECRET: keys.clinician.secret(),
    ENROLLER_SECRET: enroller.secret(),
    DONOR_SECRET: keys.donor.secret(),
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
      operator: keys.operator.publicKey(),
      relayer: keys.relayer.publicKey(),
      issuer: keys.issuer.publicKey(),
      kader: keys.kader.publicKey(),
      kader2: keys.kader2.publicKey(),
      auditor: keys.auditor.publicKey(),
      clinician: keys.clinician.publicKey(),
      donor: keys.donor.publicKey(),
    },
    token: {
      code: TOKEN_CODE,
      issuer: keys.issuer.publicKey(),
      contractId: tokenId,
      decimals: TOKEN_DECIMALS,
    },
    careProgram: {
      contractId,
      wasmHash: toHex(programUpload.wasmHash),
      rpIdHash: toHex(rpIdHash),
      policy: {
        tariffFiat: POLICY.tariffFiat.toString(),
        bonusFiat: POLICY.bonusFiat.toString(),
        fiat: POLICY.fiat,
        maxPriceAge: POLICY.maxPriceAge,
        upfrontBps: POLICY.upfrontBps,
        auditRateBps: POLICY.auditRateBps,
        auditWindow: POLICY.auditWindow,
        minVisitsForBonus: POLICY.minVisitsForBonus,
        maxVisitPayout: POLICY.maxVisitPayout.toString(),
        maxBonusPayout: POLICY.maxBonusPayout.toString(),
        endsAt,
      },
    },
    adminAccount: {
      contractId: adminAccount.contractId,
      wasmHash: SMART_ACCOUNT.wasmHash,
      ed25519Verifier: SMART_ACCOUNT.ed25519Verifier,
      holder: keys.admin.publicKey(),
      enrollmentDesk: {
        ruleId: deskRule.ruleId,
        name: ENROLLMENT_DESK.name,
        signer: enroller.publicKey(),
        functions: [...ENROLLMENT_DESK.functions],
        validUntilLedger: validUntil,
        policy: { contractId: allowlist.contractId, wasmHash: toHex(allowlistUpload.wasmHash) },
      },
    },
    accountWasm: {
      cardAccount: toHex(cardAccountUpload.wasmHash),
      patientAccount: toHex(patientAccountUpload.wasmHash),
    },
    fxOracle: {
      contractId: oracleId,
      wasmHash: toHex(oracleUpload.wasmHash),
      base: ORACLE_BASE,
      decimals: ORACLE_DECIMALS,
      rate: {
        usdIdr: rate.usdIdr,
        date: rate.date,
        source: rate.source,
        price: rate.price.toString(),
        postedTx: rateTx,
      },
    },
    transactions,
  };
  writeDeployment(deployment);
  log(`    ${explorerContract(contractId)}`);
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
