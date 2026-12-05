/**
 * Test harness: runs the real compiled program inside LiteSVM (target/deploy/mark.so for Mark v2
 * calls, target/deploy/mark_legacy.so, built with `--features legacy`, for the v1 tests).
 * No network, deterministic clock, and fake-but-byte-exact Pyth / pump.fun accounts.
 */
import { LiteSVM, Clock, FailedTransactionMetadata, TransactionMetadata } from "litesvm";
import {
  ComputeBudgetProgram,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMint2Instruction,
  MintLayout,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  AccountLayout,
} from "@solana/spl-token";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { toBig } from "../sdk/src/math.js";
import { LegacyClient, type ConfigParams, type CurrencyParams, type MarketRef, type Rule } from "../sdk/src/index.js";
import { PUMP_PROGRAM_ID, PYTH_RECEIVER_ID, pumpCurve, TOKEN_2022_PROGRAM_ID } from "../sdk/src/pdas.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const SO_PATH = path.join(here, "..", "target", "deploy", "mark.so");
export const LEGACY_SO_PATH = path.join(here, "..", "target", "deploy", "mark_legacy.so");

export const USDC = (n: number) => BigInt(Math.round(n * 1_000_000));
export const T0 = 1_000_000_000_000_000n; // 1e9 coins, 6 decimals
export const C0 = USDC(1_000);

export const DEFAULT_CONFIG = (treasury: PublicKey, tribunal: PublicKey): ConfigParams => ({
  treasury,
  tribunal,
  feeBps: 100,
  creatorShareBps: 5_000,
  bondBps: 500,
  priceWindowSecs: 120,
  priceMaxDelaySecs: 600,
  communityWindowSecs: 86_400,
  creatorExclusiveSecs: 3 * 86_400,
  tribunalTimeoutSecs: 7 * 86_400,
  staleVoidSecs: 30 * 86_400,
  paused: false,
});

export const DEFAULT_CURRENCY: CurrencyParams = {
  c0: C0,
  t0: T0,
  minTrade: USDC(0.1),
  minBond: USDC(10),
  burnable: false,
  burnBps: 0,
  enabled: true,
};

export class Env {
  svm: LiteSVM;
  /** v1 client; only meaningful with LEGACY_SO_PATH. */
  client: LegacyClient;
  admin = Keypair.generate();
  treasury = Keypair.generate();
  tribunal = Keypair.generate();
  usdcMint = Keypair.generate();
  /** The collateral mint `fund`/`ata` use: `usdcMint` unless `installMint` placed one elsewhere. */
  mint: PublicKey = this.usdcMint.publicKey;
  now = 1_800_000_000n;

  constructor(programId: PublicKey, soPath = SO_PATH) {
    if (!existsSync(soPath)) throw new Error(`${soPath} is missing: run scripts/build.sh first`);
    this.svm = new LiteSVM();
    this.svm.addProgramFromFile(programId, soPath);
    this.client = new LegacyClient(programId);
    this.setTime(this.now);
    this.svm.airdrop(this.admin.publicKey, 100n * BigInt(LAMPORTS_PER_SOL));
  }

  setTime(ts: bigint) {
    this.now = ts;
    const c = this.svm.getClock();
    this.svm.setClock(new Clock(c.slot + 1n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, ts));
    this.svm.expireBlockhash();
  }
  advance(secs: number) {
    this.setTime(this.now + BigInt(secs));
  }

  /** Send and return metadata; throws with program logs on failure. */
  send(ixs: TransactionInstruction[], signers: Keypair[], cu = 600_000): TransactionMetadata {
    const tx = new Transaction();
    tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
    tx.recentBlockhash = this.svm.latestBlockhash();
    tx.feePayer = signers[0].publicKey;
    tx.sign(...signers);
    const res = this.svm.sendTransaction(tx);
    this.svm.expireBlockhash();
    if (res instanceof FailedTransactionMetadata) {
      const logs = res.meta().logs().join("\n");
      throw new TxError(res.err().toString(), logs);
    }
    return res;
  }

  /** Expect a failure whose logs mention `code` (a MarkError name or any log text). */
  fails(ixs: TransactionInstruction[], signers: Keypair[], code: string) {
    try {
      this.send(ixs, signers);
    } catch (e) {
      if (e instanceof TxError) {
        if (!e.logs.includes(code) && !e.message.includes(code)) {
          throw new Error(`expected failure "${code}" but got:\n${e.message}\n${e.logs}`);
        }
        return;
      }
      throw e;
    }
    throw new Error(`expected failure "${code}" but transaction succeeded`);
  }

  user(sol = 10): Keypair {
    const k = Keypair.generate();
    this.svm.airdrop(k.publicKey, BigInt(sol) * BigInt(LAMPORTS_PER_SOL));
    return k;
  }

  // ------------------------------------------------------------- tokens
  createUsdc() {
    const rent = this.svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE));
    this.send(
      [
        SystemProgram.createAccount({
          fromPubkey: this.admin.publicKey,
          newAccountPubkey: this.usdcMint.publicKey,
          lamports: Number(rent),
          space: MINT_SIZE,
          programId: TOKEN_PROGRAM_ID,
        }),
        createInitializeMint2Instruction(this.usdcMint.publicKey, 6, this.admin.publicKey, null),
      ],
      [this.admin, this.usdcMint],
    );
  }

  /**
   * Materialise a 6-decimal SPL mint at a fixed address (e.g. mainnet USDC, the only collateral the
   * default build accepts) with the test admin as mint authority, and make it the funding mint.
   */
  installMint(address: PublicKey) {
    const data = Buffer.alloc(MINT_SIZE);
    MintLayout.encode(
      { mintAuthorityOption: 1, mintAuthority: this.admin.publicKey, supply: 0n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default },
      data,
    );
    this.svm.setAccount(address, {
      lamports: Number(this.svm.minimumBalanceForRentExemption(BigInt(MINT_SIZE))),
      data,
      owner: TOKEN_PROGRAM_ID,
      executable: false,
    });
    this.mint = address;
  }

  ata(owner: PublicKey, mint = this.mint, program = TOKEN_PROGRAM_ID) {
    return getAssociatedTokenAddressSync(mint, owner, true, program);
  }

  fund(owner: PublicKey, amount: bigint) {
    const ata = this.ata(owner);
    this.send(
      [
        createAssociatedTokenAccountIdempotentInstruction(this.admin.publicKey, ata, owner, this.mint),
        createMintToInstruction(this.mint, ata, this.admin.publicKey, amount),
      ],
      [this.admin],
    );
    return ata;
  }

  balance(tokenAccount: PublicKey): bigint {
    const acc = this.svm.getAccount(tokenAccount);
    if (!acc) return 0n;
    return AccountLayout.decode(Buffer.from(acc.data.slice(0, AccountLayout.span))).amount;
  }

  coinBalance(owner: PublicKey, mint: PublicKey) {
    return this.balance(getAssociatedTokenAddressSync(mint, owner, true, TOKEN_2022_PROGRAM_ID));
  }

  // ------------------------------------------------------------- protocol setup
  async bootstrap(config?: Partial<ConfigParams>, currency?: Partial<CurrencyParams>) {
    this.createUsdc();
    this.send(
      [await this.client.initConfig(this.admin.publicKey, { ...DEFAULT_CONFIG(this.treasury.publicKey, this.tribunal.publicKey), ...config })],
      [this.admin],
    );
    this.send(
      [await this.client.addCurrency(this.admin.publicKey, this.usdcMint.publicKey, TOKEN_PROGRAM_ID, { ...DEFAULT_CURRENCY, ...currency })],
      [this.admin],
    );
  }

  private nextId = 1n;
  private nextNonce = 1_000n;

  async market(creator: Keypair, rule: Rule, opts: { close?: number; settle?: number; question?: string } = {}): Promise<MarketRef> {
    const closeTs = this.now + BigInt(opts.close ?? 3_600);
    const settleTs = this.now + BigInt(opts.settle ?? opts.close ?? 3_600);
    const { ix, market, yesMint, noMint, pot } = await this.client.createMarket({
      creator: creator.publicKey,
      currencyMint: this.usdcMint.publicKey,
      currencyTokenProgram: TOKEN_PROGRAM_ID,
      marketId: this.nextId++,
      nonceYes: this.nextNonce++,
      nonceNo: this.nextNonce++,
      question: opts.question ?? "Will SOL be above $200 on Friday at 16:00 UTC?",
      title: "SOL above $200 Fri",
      ticker: "SOL200",
      uriYes: "https://mark.example/meta/yes.json",
      uriNo: "https://mark.example/meta/no.json",
      closeTs,
      settleTs,
      rule,
    });
    this.send([ix], [creator]);
    return {
      address: market,
      currencyMint: this.usdcMint.publicKey,
      currencyTokenProgram: TOKEN_PROGRAM_ID,
      yesMint,
      noMint,
      pot,
      pumpMint: rule.kind === "pump" ? rule.pumpMint : undefined,
    };
  }

  marketState(m: MarketRef): any {
    const acc = this.svm.getAccount(m.address)!;
    return this.client.decode("market", Buffer.from(acc.data));
  }

  /** What the pot must hold, recomputed independently of the program. */
  liabilities(m: MarketRef): bigint {
    const s = this.marketState(m);
    const big = (x: any) => toBig(x);
    const stage = Object.keys(s.stage)[0];
    const betting =
      stage === "settled"
        ? big(s.potYes) + big(s.potNo) - big(s.paidOut)
        : big(s.yes.c) - big(s.c0) + (big(s.no.c) - big(s.c0));
    return betting + big(s.creatorFeesOwed) + big(s.protocolFeesOwed) + big(s.bondsHeld);
  }

  // ------------------------------------------------------------- fake external accounts
  /** Byte-exact Pyth PriceUpdateV2, owned by the real receiver program id. */
  pythUpdate(feedId: Uint8Array, price: bigint, expo: number, publishTime: bigint, opts: { conf?: bigint; full?: boolean; owner?: PublicKey; prev?: bigint } = {}) {
    const disc = createHash("sha256").update("account:PriceUpdateV2").digest().subarray(0, 8);
    const parts: Buffer[] = [disc, Buffer.alloc(32, 7)];
    parts.push(opts.full === false ? Buffer.from([0, 3]) : Buffer.from([1]));
    const body = Buffer.alloc(32 + 8 + 8 + 4 + 8 + 8 + 8 + 8 + 8);
    Buffer.from(feedId).copy(body, 0);
    body.writeBigInt64LE(price, 32);
    body.writeBigUInt64LE(opts.conf ?? 1n, 40);
    body.writeInt32LE(expo, 48);
    body.writeBigInt64LE(publishTime, 52);
    body.writeBigInt64LE(opts.prev ?? 0n, 60); // prev_publish_time
    parts.push(body);
    const data = Buffer.concat(parts);
    const key = Keypair.generate().publicKey;
    this.svm.setAccount(key, {
      lamports: Number(this.svm.minimumBalanceForRentExemption(BigInt(data.length))),
      data,
      owner: opts.owner ?? PYTH_RECEIVER_ID,
      executable: false,
    });
    return key;
  }

  /** Byte-exact pump.fun BondingCurve at its real derived address. */
  setPumpCurve(pumpMint: PublicKey, complete: boolean, opts: { owner?: PublicKey; at?: PublicKey; realSol?: bigint; disc?: string } = {}) {
    const disc = createHash("sha256").update(opts.disc ?? "account:BondingCurve").digest().subarray(0, 8);
    const data = Buffer.alloc(8 + 8 * 5 + 1 + 32 + 16);
    disc.copy(data, 0);
    data.writeBigUInt64LE(opts.realSol ?? 0n, 32); // real_sol_reserves (lamports)
    data[48] = complete ? 1 : 0;
    const key = opts.at ?? pumpCurve(pumpMint);
    this.svm.setAccount(key, {
      lamports: Number(this.svm.minimumBalanceForRentExemption(BigInt(data.length))),
      data,
      owner: opts.owner ?? PUMP_PROGRAM_ID,
      executable: false,
    });
    return key;
  }
}

export class TxError extends Error {
  constructor(message: string, public logs: string) {
    super(message);
  }
}

export { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID };
