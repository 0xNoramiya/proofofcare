// `npm run admin -- <action> [id]`: the calls the console's keys cannot make.
//
//   revoke-patient <handle>     a lost card or patient account can no longer sign
//   remove-kader <G...>         also remove-auditor, remove-clinician
//   register-kader <G...>       also register-auditor, register-clinician
//   withdraw-unspent            the donor's call, after the program's end date
//
// The program holder's key signs all but the last, under the default rule of
// the admin smart account. DEPLOYMENT=hosted selects the public console's program.
import { StrKey } from "@stellar/stellar-sdk";
import { keypairFromEnv, loadEnv, readDeployment } from "../src/config.ts";
import { DEFAULT_RULE, callAsAccount, ed25519Signer } from "../src/smartaccount.ts";
import { TxError, careProgramClient, decodeError, explorerTx, rpcServer, signAndSubmit, submit } from "../src/stellar.ts";
import { formatTusd } from "../src/program.ts";

const STAFF = /^(register|remove)-(kader|auditor|clinician)$/;

function usage(problem: string): never {
  console.error(`${problem}\nUsage: npm run admin -- revoke-patient <handle> | remove-kader <G...> | register-kader <G...> | withdraw-unspent`);
  process.exit(2);
}

const [action = "", id = ""] = process.argv.slice(2);
let args: Record<string, unknown>;
const staff = STAFF.exec(action);
if (action === "withdraw-unspent") {
  args = {};
} else if (action === "revoke-patient") {
  if (!/^[0-9a-f]{64}$/.test(id)) usage("The patient handle is 64 hexadecimal characters.");
  args = { patient: Buffer.from(id, "hex") };
} else if (staff) {
  if (!StrKey.isValidEd25519PublicKey(id)) usage("The account is a public key that starts with G.");
  args = { [staff[2]!]: id };
} else {
  usage(action ? `Unknown action "${action}".` : "Choose an action.");
}

loadEnv();
const deployment = readDeployment();
const programId = deployment.careProgram.contractId;
const signer = keypairFromEnv(action === "withdraw-unspent" ? "DONOR_SECRET" : "ADMIN_SECRET");
const program = await careProgramClient(programId, signer);
try {
  if (action === "withdraw-unspent") {
    const out = await signAndSubmit(await program.withdraw_unspent(), program.spec);
    console.log(`${formatTusd(out.result.unwrap())} returned to ${signer.publicKey()}\n${explorerTx(out.hash)}`);
  } else {
    const method = action.replace("-", "_");
    const server = rpcServer();
    const call = { contractId: programId, method, args: program.spec.funcArgsToScVals(method, args) };
    const tx = await callAsAccount(server, signer, call, deployment.adminAccount.contractId, [ed25519Signer(signer)], [DEFAULT_RULE]);
    console.log(`${action} ${id}\n${explorerTx((await submit(server, tx)).hash)}`);
  }
} catch (err) {
  const { name, code, detail } = decodeError(err instanceof TxError && err.decoded ? err.decoded.detail : err, program.spec);
  console.error(`${action} failed: ${name}${code === undefined ? "" : ` (#${code})`}`);
  if (name === "Unknown") console.error(detail);
  process.exitCode = 1;
}
