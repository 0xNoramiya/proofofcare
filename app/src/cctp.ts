/**
 * USDC from another chain into a grant's deposit address, with Circle's
 * Cross-Chain Transfer Protocol (CCTP v2), on testnets.
 *
 * Source: Arc testnet, Circle's EVM chain, where gas is paid in USDC. The
 * donor's wallet burns USDC with TokenMessengerV2.depositForBurnWithHook. The
 * burn names the grant_receiver contract on Stellar as both mint recipient and
 * destination caller, and carries the grant's deposit address (W...) in its
 * hook data. Circle's attestation service signs the burn message. On Stellar,
 * grant_receiver.receive hands message and attestation to Circle's
 * MessageTransmitter, which mints USDC to the receiver, and the receiver
 * forwards exactly that amount to the grant's deposit address.
 *
 * Addresses were read from the chains themselves: the Stellar forwarder's
 * configuration, the TokenMessengerMinter's token mapping for Arc USDC, and
 * the Arc MessageTransmitter's local domain.
 */
import { StrKey, contract, rpc, type Keypair } from "@stellar/stellar-sdk";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  erc20Abi,
  http,
  parseAbi,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { TESTNET, signAndSubmit } from "./stellar.ts";

export const ARC_TESTNET = defineChain({
  id: 5_042_002,
  name: "Arc Testnet",
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.testnet.arc.io"] } },
  blockExplorers: { default: { name: "Arcscan", url: "https://testnet.arcscan.app" } },
  testnet: true,
});

export const CCTP = {
  arc: {
    domain: 26,
    usdc: "0x3600000000000000000000000000000000000000" as Hex,
    usdcDecimals: 6,
    tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA" as Hex,
    messageTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275" as Hex,
    explorer: "https://testnet.arcscan.app",
  },
  stellar: {
    domain: 27,
    messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
    tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  },
} as const;

/** Circle's testnet attestation service. Override with CCTP_IRIS_URL. */
export function irisUrl(): string {
  return process.env.CCTP_IRIS_URL ?? "https://iris-api-sandbox.circle.com";
}

/** Standard (finalized) transfer: Circle attests once the burn is final. */
export const FINALITY_FINALIZED = 2000;

const tokenMessengerAbi = parseAbi([
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
]);

/**
 * Hook data naming a Stellar recipient, in the layout of Circle's
 * CctpForwarder: 24 reserved zero bytes, version 0 (u32), the strkey's length
 * (u32), the strkey as text. Only grant deposit addresses (W...) are built.
 */
export function grantHookData(depositAddress: string): Buffer {
  if (!StrKey.isValidMuxedContract(depositAddress)) {
    throw new Error(`not a muxed contract address: ${depositAddress}`);
  }
  const header = Buffer.alloc(32);
  header.writeUInt32BE(0, 24);
  header.writeUInt32BE(depositAddress.length, 28);
  return Buffer.concat([header, Buffer.from(depositAddress, "ascii")]);
}

/** A Stellar contract address as the 32-byte slot a CCTP message carries. */
export function contractBytes32(contractId: string): Hex {
  return `0x${Buffer.from(StrKey.decodeContract(contractId)).toString("hex")}`;
}

/** USDC amount in Arc's 6 decimals to Stellar's 7. */
export const arcToStellarUnits = (amount: bigint): bigint => amount * 10n;

export function arcClients(privateKey: Hex) {
  const account: PrivateKeyAccount = privateKeyToAccount(privateKey);
  const transport = http(ARC_TESTNET.rpcUrls.default.http[0]);
  return {
    account,
    publicClient: createPublicClient({ chain: ARC_TESTNET, transport }),
    walletClient: createWalletClient({ account, chain: ARC_TESTNET, transport }),
  };
}

export type ArcClients = ReturnType<typeof arcClients>;

export async function arcUsdcBalance(arc: ArcClients): Promise<bigint> {
  return arc.publicClient.readContract({
    address: CCTP.arc.usdc,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [arc.account.address],
  });
}

/** Circle's minimum fee for a burn from Arc to Stellar at a finality level, in basis points. */
export async function burnFeeBps(finality = FINALITY_FINALIZED): Promise<number> {
  const url = `${irisUrl()}/v2/burn/USDC/fees/${CCTP.arc.domain}/${CCTP.stellar.domain}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const fees = (await res.json()) as Array<{ finalityThreshold: number; minimumFee: number }>;
  const fee = fees.find((f) => f.finalityThreshold === finality);
  if (!fee) throw new Error(`${url}: no fee for finality ${finality}`);
  return fee.minimumFee;
}

export interface Burn {
  approveTx?: Hex;
  burnTx: Hex;
  maxFee: bigint;
}

/**
 * Burns `amount` (6 decimals) of Arc USDC for a grant on Stellar: approves the
 * TokenMessengerV2 if needed, then burns with the grant's address in the hook.
 */
export async function burnForGrant(
  arc: ArcClients,
  opts: { amount: bigint; receiverId: string; depositAddress: string; feeBps: number },
): Promise<Burn> {
  const { amount, receiverId, depositAddress, feeBps } = opts;
  // The fee is charged on the destination side, in basis points of the amount.
  const maxFee = (amount * BigInt(Math.ceil(feeBps * 100)) + 999_999n) / 1_000_000n;
  let approveTx: Hex | undefined;
  const allowance = await arc.publicClient.readContract({
    address: CCTP.arc.usdc,
    abi: erc20Abi,
    functionName: "allowance",
    args: [arc.account.address, CCTP.arc.tokenMessenger],
  });
  if (allowance < amount) {
    approveTx = await arc.walletClient.writeContract({
      address: CCTP.arc.usdc,
      abi: erc20Abi,
      functionName: "approve",
      args: [CCTP.arc.tokenMessenger, amount],
    });
    const receipt = await arc.publicClient.waitForTransactionReceipt({ hash: approveTx });
    if (receipt.status !== "success") throw new Error(`approve failed: ${approveTx}`);
  }
  const receiver = contractBytes32(receiverId);
  const burnTx = await arc.walletClient.writeContract({
    address: CCTP.arc.tokenMessenger,
    abi: tokenMessengerAbi,
    functionName: "depositForBurnWithHook",
    args: [
      amount,
      CCTP.stellar.domain,
      receiver,
      CCTP.arc.usdc,
      receiver,
      maxFee,
      FINALITY_FINALIZED,
      `0x${grantHookData(depositAddress).toString("hex")}`,
    ],
  });
  const receipt = await arc.publicClient.waitForTransactionReceipt({ hash: burnTx });
  if (receipt.status !== "success") throw new Error(`depositForBurnWithHook failed: ${burnTx}`);
  return { approveTx, burnTx, maxFee };
}

export interface Attested {
  message: Buffer;
  attestation: Buffer;
}

/** Polls Circle's attestation service until the burn's message is signed. */
export async function waitForAttestation(
  burnTx: Hex,
  opts: { timeoutMs?: number; intervalMs?: number; onWait?: (status: string) => void } = {},
): Promise<Attested> {
  const { timeoutMs = 30 * 60_000, intervalMs = 10_000, onWait } = opts;
  const url = `${irisUrl()}/v2/messages/${CCTP.arc.domain}?transactionHash=${burnTx}`;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await fetch(url);
    let status = `HTTP ${res.status}`;
    if (res.ok) {
      const body = (await res.json()) as { messages?: Array<{ message: string; attestation: string; status: string }> };
      const msg = body.messages?.[0];
      if (msg?.status === "complete" && msg.attestation.startsWith("0x")) {
        return { message: Buffer.from(msg.message.slice(2), "hex"), attestation: Buffer.from(msg.attestation.slice(2), "hex") };
      }
      status = msg?.status ?? "not indexed yet";
    } else if (res.status !== 404) {
      throw new Error(`${url}: HTTP ${res.status}`);
    }
    if (Date.now() > deadline) throw new Error(`no attestation for ${burnTx} after ${timeoutMs / 60_000} min (${status})`);
    onWait?.(status);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

export interface GrantReceiver {
  receive(args: { message: Buffer; attestation: Buffer }): Promise<contract.AssembledTransaction<readonly [bigint, bigint]>>;
  program(): Promise<contract.AssembledTransaction<string>>;
}

export async function grantReceiverClient(contractId: string, signer: Keypair) {
  return contract.Client.from<GrantReceiver>({
    contractId,
    rpcUrl: TESTNET.rpcUrl,
    networkPassphrase: TESTNET.networkPassphrase,
    publicKey: signer.publicKey(),
    ...contract.basicNodeSigner(signer, TESTNET.networkPassphrase),
  });
}

/** Submits the attested message to grant_receiver.receive. Anyone can; the relayer does. */
export async function receiveForGrant(
  _server: rpc.Server,
  relayer: Keypair,
  receiverId: string,
  attested: Attested,
  send?: Parameters<typeof signAndSubmit>[2],
) {
  const receiver = await grantReceiverClient(receiverId, relayer);
  const tx = await receiver.receive({ message: attested.message, attestation: attested.attestation });
  const out = await signAndSubmit(tx, receiver.spec, send);
  const [grant, amount] = out.result;
  return { hash: out.hash, grant: BigInt(grant), amount: BigInt(amount), events: out.events };
}

/**
 * The message a burn from Arc for this receiver produces, with a placeholder
 * nonce, sender and amount. Used only to simulate before burning.
 */
export function sampleMessage(receiverId: string, depositAddress: string, amount: bigint): Buffer {
  const u32 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(v);
    return b;
  };
  const u256 = (v: bigint) => Buffer.from(v.toString(16).padStart(64, "0"), "hex");
  const receiver = Buffer.from(StrKey.decodeContract(receiverId));
  const evm = (address: Hex) => Buffer.concat([Buffer.alloc(12), Buffer.from(address.slice(2), "hex")]);
  const body = Buffer.concat([
    u32(1),
    evm(CCTP.arc.usdc),
    receiver,
    u256(amount),
    evm(CCTP.arc.tokenMessenger),
    u256(0n),
    u256(0n),
    u256(0n),
    grantHookData(depositAddress),
  ]);
  return Buffer.concat([
    u32(1),
    u32(CCTP.arc.domain),
    u32(CCTP.stellar.domain),
    Buffer.alloc(32, 1),
    evm(CCTP.arc.tokenMessenger),
    Buffer.from(StrKey.decodeContract(CCTP.stellar.tokenMessengerMinter)),
    receiver,
    u32(FINALITY_FINALIZED),
    u32(0),
    body,
  ]);
}

/**
 * Simulates grant_receiver.receive with a sample message and a dummy
 * attestation. It must fail inside Circle's MessageTransmitter, which shows
 * the receiver is deployed, accepts the grant address and calls the
 * transmitter. Returns the simulation's error text.
 */
export async function preflightReceive(server: rpc.Server, relayer: Keypair, receiverId: string, depositAddress: string) {
  const receiver = await grantReceiverClient(receiverId, relayer);
  const tx = await receiver.receive({
    message: sampleMessage(receiverId, depositAddress, 1_000_000n),
    attestation: Buffer.alloc(65, 1),
  });
  const sim = tx.simulation;
  if (!sim || !rpc.Api.isSimulationError(sim)) throw new Error("preflight: a dummy attestation was accepted");
  const reached = (sim.events ?? []).some(({ event }) => {
    const [kind, target, fn] = event.body.v0.topics;
    return (
      kind?.type === "scvSymbol" &&
      kind.value === "fn_call" &&
      target?.type === "scvBytes" &&
      StrKey.encodeContract(Buffer.from(target.bytes.value)) === CCTP.stellar.messageTransmitter &&
      fn?.type === "scvSymbol" &&
      fn.value === "receive_message"
    );
  });
  if (!reached) throw new Error(`preflight: the receiver did not reach the MessageTransmitter: ${sim.error}`);
  return sim.error;
}
