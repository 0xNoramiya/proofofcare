// `make check`: verifies the toolchain and that Stellar testnet is reachable
// and on the expected protocol. Exits non-zero if anything required is missing.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEPLOYMENT_PATH, ENV_PATH, ROOT } from "../src/config.ts";
import { TESTNET, rpcServer } from "../src/stellar.ts";

const EXPECTED_PROTOCOL = 30;

type Level = "ok" | "fail" | "info";
const rows: Array<{ level: Level; name: string; detail: string }> = [];
const add = (level: Level, name: string, detail: string) => rows.push({ level, name, detail });

function run(cmd: string, args: string[]): string | undefined {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return undefined;
  }
}

/** Compares dotted versions numerically: returns true if `have` >= `want`. */
function atLeast(have: string, want: string): boolean {
  const a = have.split(".").map(Number);
  const b = want.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

function versionCheck(name: string, have: string | undefined, want: string, hint: string): void {
  if (!have) add("fail", name, `not found. ${hint}`);
  else if (!atLeast(have, want)) add("fail", name, `${have} found, need ${want}+. ${hint}`);
  else add("ok", name, have);
}

async function main(): Promise<void> {
  versionCheck("Node.js", process.versions.node, "22.12.0", "Install Node 22.12 or newer.");

  // rust-toolchain.toml pins the exact compiler so the Wasm matches the deployed hash.
  const pinned = readFileSync(join(ROOT, "rust-toolchain.toml"), "utf8").match(/channel = "([^"]+)"/)?.[1] ?? "?";
  const rustc = run("rustc", ["--version"])?.match(/rustc (\d+\.\d+\.\d+)/)?.[1];
  if (!rustc) add("fail", "Rust (rustc)", "not found. Install rustup (https://rustup.rs), then run: rustup toolchain install");
  else if (rustc !== pinned) add("fail", "Rust (rustc)", `${rustc} active, ${pinned} pinned. Run: rustup toolchain install`);
  else add("ok", "Rust (rustc)", `${rustc} (pinned in rust-toolchain.toml)`);

  const targets = run("rustup", ["target", "list", "--installed"]);
  if (targets === undefined) add("info", "wasm32v1-none target", "rustup not found; cannot check");
  else if (targets.split("\n").includes("wasm32v1-none")) add("ok", "wasm32v1-none target", "installed");
  else add("fail", "wasm32v1-none target", "missing. Run: rustup toolchain install");

  const stellar = run("stellar", ["--version"])?.match(/stellar (\d+\.\d+\.\d+)/)?.[1];
  versionCheck(
    "Stellar CLI",
    stellar,
    "30.0.1",
    "See https://developers.stellar.org/docs/tools/cli/install-cli",
  );

  const lock = readFileSync(join(ROOT, "Cargo.lock"), "utf8");
  // Cargo qualifies dependencies by version when the lockfile contains more
  // than one SDK. The allowlist policy uses an older SDK than care-program.
  const program = lock.split("[[package]]").find((entry) => entry.trimStart().startsWith('name = "care-program"'));
  const dependency = program?.match(/"soroban-sdk(?: ([^"]+))?"/);
  const sdk = dependency && (dependency[1] ?? lock.match(/name = "soroban-sdk"\r?\nversion = "([^"]+)"/)?.[1]);
  if (sdk?.startsWith(`${EXPECTED_PROTOCOL}.`)) add("ok", "soroban-sdk (Cargo.lock)", sdk);
  else add("fail", "soroban-sdk (Cargo.lock)", `${sdk ?? "missing"}, expected ${EXPECTED_PROTOCOL}.x`);

  const sdkPackage = [
    join(ROOT, "app", "node_modules", "@stellar", "stellar-sdk", "package.json"),
    join(ROOT, "node_modules", "@stellar", "stellar-sdk", "package.json"),
  ].find((path) => existsSync(path));
  if (sdkPackage) {
    const { version } = JSON.parse(readFileSync(sdkPackage, "utf8")) as { version: string };
    versionCheck("@stellar/stellar-sdk", version, "17.4.0", "Run: npm ci");
  } else {
    add("fail", "@stellar/stellar-sdk", "not installed. Run: npm ci");
  }

  try {
    const server = rpcServer();
    const network = await server.getNetwork();
    const info = await server.getVersionInfo();
    if (network.passphrase !== TESTNET.networkPassphrase) {
      add("fail", "Testnet RPC", `unexpected passphrase "${network.passphrase}"`);
    } else if (Number(network.protocolVersion) !== EXPECTED_PROTOCOL) {
      add("fail", "Testnet RPC", `protocol ${network.protocolVersion}, expected ${EXPECTED_PROTOCOL}`);
    } else {
      add("ok", "Testnet RPC", `${TESTNET.rpcUrl} (protocol ${network.protocolVersion}, rpc ${info.version})`);
    }
  } catch (err) {
    add("fail", "Testnet RPC", `${TESTNET.rpcUrl} unreachable: ${(err as Error).message}`);
  }

  try {
    const res = await fetch(TESTNET.friendbotUrl, { method: "GET" });
    // Friendbot answers 400 without an address; any HTTP answer means it is up.
    add(res.status < 500 ? "ok" : "fail", "Friendbot", `${TESTNET.friendbotUrl} (HTTP ${res.status})`);
  } catch (err) {
    add("fail", "Friendbot", `unreachable: ${(err as Error).message}`);
  }

  add("info", ".env", existsSync(ENV_PATH) ? "present" : "absent (created by make setup / make demo)");
  if (existsSync(DEPLOYMENT_PATH)) {
    const d = JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8")) as { careProgram?: { contractId?: string } };
    add("info", "deployments/testnet.json", `care_program ${d.careProgram?.contractId ?? "?"}`);
  } else {
    add("info", "deployments/testnet.json", "absent (created by make setup / make demo)");
  }

  const width = Math.max(...rows.map((r) => r.name.length));
  for (const r of rows) {
    const tag = r.level === "ok" ? " OK " : r.level === "fail" ? "FAIL" : "INFO";
    console.log(`[${tag}] ${r.name.padEnd(width)}  ${r.detail}`);
  }
  const failures = rows.filter((r) => r.level === "fail").length;
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

void main();
