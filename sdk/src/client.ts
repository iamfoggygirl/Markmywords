import { BorshAccountsCoder, BorshCoder, Program, type Idl } from "@anchor-lang/core";
import {
  getAssociatedTokenAddressSync,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, type Connection, type TransactionInstruction } from "@solana/web3.js";
import BN from "bn.js";

import idlJson from "./idl/mark_legacy.json" with { type: "json" };
import { pdas, pumpCurve, TOKEN_2022_PROGRAM_ID } from "./pdas";

export const LEGACY_IDL = idlJson as Idl;
export type Side = "yes" | "no";
export type Outcome = "yes" | "no" | "void";

export type Rule =
  | { kind: "price"; feedId: Uint8Array | number[]; strike: bigint; strikeExpo: number; above: boolean }
  | { kind: "pump"; pumpMint: PublicKey }
  | { kind: "community" };

const side = (s: Side) => (s === "yes" ? { yes: {} } : { no: {} });
const outcome = (o: Outcome) => ({ [o]: {} });
const bn = (v: bigint | number) => new BN(v.toString());

function ruleArg(r: Rule) {
  switch (r.kind) {
    case "price":
      return { price: { feedId: Array.from(r.feedId), strike: bn(r.strike), strikeExpo: r.strikeExpo, above: r.above } };
    case "pump":
      return { pump: { pumpMint: r.pumpMint } };
    case "community":
      return { community: {} };
  }
}

/** Builds v1 (legacy bonding-curve) instructions for the `legacy` build of the Mark program. Accounts are always passed explicitly (no RPC lookups needed). */
export class LegacyClient {
  readonly program: Program;
  readonly programId: PublicKey;
  readonly pda: ReturnType<typeof pdas>;
  readonly coder: BorshCoder;

  constructor(programId?: PublicKey, connection?: Connection) {
    const idl = { ...LEGACY_IDL, address: (programId ?? new PublicKey(LEGACY_IDL.address)).toBase58() } as Idl;
    this.program = new Program(idl, (connection ? { connection } : {}) as never);
    this.programId = this.program.programId;
    this.pda = pdas(this.programId);
    this.coder = new BorshCoder(idl);
  }

  // ---------------------------------------------------------------- decoding
  /** Decode a v1 account (camelCase fields, BN numbers). */
  decode<T = any>(name: "market" | "config" | "currency" | "profile", data: Buffer): T {
    return (this.program.coder.accounts as BorshAccountsCoder).decode(name, data) as T;
  }

  // ---------------------------------------------------------------- admin
  initConfig(admin: PublicKey, p: ConfigParams) {
    return this.program.methods
      .initConfig(configArg(p))
      .accountsStrict({ admin, config: this.pda.config(), systemProgram: SystemProgram.programId })
      .instruction();
  }

  setConfig(admin: PublicKey, p: ConfigParams, newAdmin: PublicKey | null = null) {
    return this.program.methods
      .setConfig(configArg(p), newAdmin)
      .accountsStrict({ admin, config: this.pda.config() })
      .instruction();
  }

  addCurrency(admin: PublicKey, mint: PublicKey, tokenProgram: PublicKey, p: CurrencyParams) {
    return this.program.methods
      .addCurrency(currencyArg(p))
      .accountsStrict({
        admin,
        config: this.pda.config(),
        mint,
        currency: this.pda.currency(mint),
        tokenProgram,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
  }

  // ---------------------------------------------------------------- markets
  async createMarket(a: {
    creator: PublicKey;
    currencyMint: PublicKey;
    currencyTokenProgram: PublicKey;
    marketId: bigint;
    nonceYes: bigint;
    nonceNo: bigint;
    question: string;
    title: string;
    ticker: string;
    uriYes: string;
    uriNo: string;
    closeTs: bigint;
    settleTs: bigint;
    rule: Rule;
  }): Promise<{ ix: TransactionInstruction; market: PublicKey; yesMint: PublicKey; noMint: PublicKey; pot: PublicKey }> {
    const market = this.pda.market(a.creator, a.marketId);
    const yesMint = this.pda.coinMint(a.nonceYes);
    const noMint = this.pda.coinMint(a.nonceNo);
    const pot = this.pda.pot(market);
    const ix = await this.program.methods
      .createMarket({
        marketId: bn(a.marketId),
        nonceYes: bn(a.nonceYes),
        nonceNo: bn(a.nonceNo),
        question: a.question,
        title: a.title,
        ticker: a.ticker,
        uriYes: a.uriYes,
        uriNo: a.uriNo,
        closeTs: bn(a.closeTs),
        settleTs: bn(a.settleTs),
        rule: ruleArg(a.rule),
      })
      .accountsStrict({
        creator: a.creator,
        config: this.pda.config(),
        currency: this.pda.currency(a.currencyMint),
        currencyMint: a.currencyMint,
        market,
        yesMint,
        noMint,
        pot,
        profile: this.pda.profile(a.creator),
        currencyTokenProgram: a.currencyTokenProgram,
        token2022Program: TOKEN_2022_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .instruction();
    return { ix, market, yesMint, noMint, pot };
  }

  private tradeAccounts(m: MarketRef, trader: PublicKey, s: Side, traderCurrency?: PublicKey) {
    const coinMint = s === "yes" ? m.yesMint : m.noMint;
    return {
      trader,
      config: this.pda.config(),
      market: m.address,
      currencyMint: m.currencyMint,
      coinMint,
      traderCurrency:
        traderCurrency ?? getAssociatedTokenAddressSync(m.currencyMint, trader, true, m.currencyTokenProgram),
      traderCoins: getAssociatedTokenAddressSync(coinMint, trader, true, TOKEN_2022_PROGRAM_ID),
      pot: m.pot,
      currencyTokenProgram: m.currencyTokenProgram,
      token2022Program: TOKEN_2022_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
  }

  private pumpRemaining(m: MarketRef) {
    return m.pumpMint ? [{ pubkey: pumpCurve(m.pumpMint), isSigner: false, isWritable: false }] : [];
  }

  buy(m: MarketRef, trader: PublicKey, s: Side, amountIn: bigint, minCoinsOut: bigint, traderCurrency?: PublicKey) {
    return this.program.methods
      .buy(side(s), bn(amountIn), bn(minCoinsOut))
      .accountsStrict(this.tradeAccounts(m, trader, s, traderCurrency))
      .remainingAccounts(this.pumpRemaining(m))
      .instruction();
  }

  sell(m: MarketRef, trader: PublicKey, s: Side, coinsIn: bigint, minOut: bigint, traderCurrency?: PublicKey) {
    return this.program.methods
      .sell(side(s), bn(coinsIn), bn(minOut))
      .accountsStrict(this.tradeAccounts(m, trader, s, traderCurrency))
      .remainingAccounts(this.pumpRemaining(m))
      .instruction();
  }

  // ---------------------------------------------------------------- settlement
  private settleAccounts(m: MarketRef, caller: PublicKey, oracle: PublicKey) {
    return {
      caller,
      config: this.pda.config(),
      market: m.address,
      currencyMint: m.currencyMint,
      pot: m.pot,
      currencyTokenProgram: m.currencyTokenProgram,
      oracle,
    };
  }

  settlePrice(m: MarketRef, caller: PublicKey, priceUpdate: PublicKey) {
    return this.program.methods.settlePrice().accountsStrict(this.settleAccounts(m, caller, priceUpdate)).instruction();
  }
  finalizePrice(m: MarketRef, caller: PublicKey) {
    return this.program.methods.finalizePrice().accountsStrict(this.settleAccounts(m, caller, m.address)).instruction();
  }
  settlePump(m: MarketRef, caller: PublicKey) {
    if (!m.pumpMint) throw new Error("not a pump market");
    return this.program.methods.settlePump().accountsStrict(this.settleAccounts(m, caller, pumpCurve(m.pumpMint))).instruction();
  }
  voidStale(m: MarketRef, caller: PublicKey) {
    return this.program.methods.voidStale().accountsStrict(this.settleAccounts(m, caller, m.address)).instruction();
  }

  private bondedAccounts(m: MarketRef, caller: PublicKey, callerCurrency?: PublicKey) {
    return {
      caller,
      config: this.pda.config(),
      market: m.address,
      currencyMint: m.currencyMint,
      callerCurrency:
        callerCurrency ?? getAssociatedTokenAddressSync(m.currencyMint, caller, true, m.currencyTokenProgram),
      pot: m.pot,
      currencyTokenProgram: m.currencyTokenProgram,
    };
  }
  propose(m: MarketRef, caller: PublicKey, o: Outcome, evidence: string, callerCurrency?: PublicKey) {
    return this.program.methods.propose(outcome(o), evidence).accountsStrict(this.bondedAccounts(m, caller, callerCurrency)).instruction();
  }
  challenge(m: MarketRef, caller: PublicKey, callerCurrency?: PublicKey) {
    return this.program.methods.challenge().accountsStrict(this.bondedAccounts(m, caller, callerCurrency)).instruction();
  }

  private resolveAccounts(m: MarketRef, caller: PublicKey, proposerCurrency: PublicKey, challengerCurrency: PublicKey | null) {
    return {
      caller,
      config: this.pda.config(),
      market: m.address,
      currencyMint: m.currencyMint,
      pot: m.pot,
      proposerCurrency,
      challengerCurrency,
      currencyTokenProgram: m.currencyTokenProgram,
    } as any; // optional account: null is valid for Anchor but not in its static types
  }
  finalizeProposal(m: MarketRef, caller: PublicKey, proposerCurrency: PublicKey) {
    return this.program.methods.finalizeProposal().accountsStrict(this.resolveAccounts(m, caller, proposerCurrency, null)).instruction();
  }
  tribunalRule(m: MarketRef, tribunal: PublicKey, o: Outcome, proposerCurrency: PublicKey, challengerCurrency: PublicKey) {
    return this.program.methods
      .tribunalRule(outcome(o))
      .accountsStrict(this.resolveAccounts(m, tribunal, proposerCurrency, challengerCurrency))
      .instruction();
  }
  disputeTimeout(m: MarketRef, caller: PublicKey, proposerCurrency: PublicKey, challengerCurrency: PublicKey) {
    return this.program.methods
      .disputeTimeout()
      .accountsStrict(this.resolveAccounts(m, caller, proposerCurrency, challengerCurrency))
      .instruction();
  }

  // ---------------------------------------------------------------- after settlement
  private redeemAccounts(m: MarketRef, owner: PublicKey, s: Side, ownerCurrency?: PublicKey) {
    const coinMint = s === "yes" ? m.yesMint : m.noMint;
    return {
      owner,
      market: m.address,
      currencyMint: m.currencyMint,
      coinMint,
      ownerCoins: getAssociatedTokenAddressSync(coinMint, owner, true, TOKEN_2022_PROGRAM_ID),
      ownerCurrency: ownerCurrency ?? getAssociatedTokenAddressSync(m.currencyMint, owner, true, m.currencyTokenProgram),
      pot: m.pot,
      profile: this.pda.profile(owner),
      currencyTokenProgram: m.currencyTokenProgram,
      token2022Program: TOKEN_2022_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    };
  }
  redeem(m: MarketRef, owner: PublicKey, s: Side, coins: bigint, close = true, ownerCurrency?: PublicKey) {
    return this.program.methods.redeem(side(s), bn(coins), close).accountsStrict(this.redeemAccounts(m, owner, s, ownerCurrency)).instruction();
  }
  burnToAsh(m: MarketRef, owner: PublicKey, s: Side, coins: bigint, ownerCurrency?: PublicKey) {
    return this.program.methods.burnToAsh(side(s), bn(coins)).accountsStrict(this.redeemAccounts(m, owner, s, ownerCurrency)).instruction();
  }
  private claimAccounts(m: MarketRef, caller: PublicKey, destination: PublicKey) {
    return {
      caller,
      config: this.pda.config(),
      market: m.address,
      currencyMint: m.currencyMint,
      destination,
      pot: m.pot,
      currencyTokenProgram: m.currencyTokenProgram,
    };
  }
  claimCreatorFees(m: MarketRef, caller: PublicKey, destination: PublicKey) {
    return this.program.methods.claimCreatorFees().accountsStrict(this.claimAccounts(m, caller, destination)).instruction();
  }
  claimProtocolFees(m: MarketRef, caller: PublicKey, destination: PublicKey) {
    return this.program.methods.claimProtocolFees().accountsStrict(this.claimAccounts(m, caller, destination)).instruction();
  }
}

export interface MarketRef {
  address: PublicKey;
  currencyMint: PublicKey;
  currencyTokenProgram: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  pot: PublicKey;
  pumpMint?: PublicKey;
}

export interface ConfigParams {
  treasury: PublicKey;
  tribunal: PublicKey;
  feeBps: number;
  creatorShareBps: number;
  bondBps: number;
  priceWindowSecs: number;
  priceMaxDelaySecs: number;
  communityWindowSecs: number;
  creatorExclusiveSecs: number;
  tribunalTimeoutSecs: number;
  staleVoidSecs: number;
  paused: boolean;
}

export interface CurrencyParams {
  c0: bigint;
  t0: bigint;
  minTrade: bigint;
  minBond: bigint;
  burnable: boolean;
  burnBps: number;
  enabled: boolean;
}

const configArg = (p: ConfigParams) => ({
  ...p,
  priceWindowSecs: bn(p.priceWindowSecs),
  priceMaxDelaySecs: bn(p.priceMaxDelaySecs),
  communityWindowSecs: bn(p.communityWindowSecs),
  creatorExclusiveSecs: bn(p.creatorExclusiveSecs),
  tribunalTimeoutSecs: bn(p.tribunalTimeoutSecs),
  staleVoidSecs: bn(p.staleVoidSecs),
});

const currencyArg = (p: CurrencyParams) => ({
  ...p,
  c0: bn(p.c0),
  t0: bn(p.t0),
  minTrade: bn(p.minTrade),
  minBond: bn(p.minBond),
});
