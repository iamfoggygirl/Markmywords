/**
 * Mark v2 SDK: calls on the pm-AMM.
 * Builds every instruction a wallet needs: launch a call, provide liquidity, trade YES/NO,
 * settle (anyone), observe a launchpad graduation (anyone), vote as a judge, expire a call after
 * its grace period (anyone), claim winnings and claim the caller's fee share.
 */
import { Program, BorshAccountsCoder, type Idl } from "@anchor-lang/core";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import BN from "bn.js";
import markIdl from "./idl/mark.json" with { type: "json" };
import pmIdl from "./idl/pm_amm.json" with { type: "json" };
import { pumpCurve } from "./pdas";

export const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
export const METAPLEX_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const PM_AMM_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
/** Devnet mock USDC used by the pm-AMM faucet. Accepted only by a `--features devnet` build. */
export const DEVNET_MUSDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
/** Circle USDC on mainnet. The only collateral the default build accepts. */
export const MAINNET_USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/** Seconds after the deadline before `expire` applies the default outcome (mirrors GRACE_SECS). */
export const GRACE_SECS = 7 * 24 * 60 * 60;
/** Shortest call the program accepts (the pm-AMM needs end_ts > now + 300). */
export const MIN_CALL_OPEN_SECS = 301;
/** Longest launchpad call. */
export const MAX_LAUNCHPAD_OPEN_SECS = 72 * 60 * 60;
export const MAX_JUDGES = 3;

export type JudgeRule = { judges: PublicKey[]; count: number; threshold: number };
export type CallRule =
  | { price: { feedId: number[]; strike: BN; strikeExpo: number; above: boolean } }
  | { launchpad: { pumpMint: PublicKey } }
  | { judge: JudgeRule };
export type Vote = "yes" | "no" | "void";

/** A Judge rule for 1-3 distinct judges (none may be the caller). Threshold is the majority. */
export function judgeRule(judges: PublicKey[]): CallRule {
  if (judges.length < 1 || judges.length > MAX_JUDGES) throw new Error("a call needs 1 to 3 judges");
  const slots = [...judges, ...Array(MAX_JUDGES - judges.length).fill(PublicKey.default)];
  return { judge: { judges: slots, count: judges.length, threshold: Math.floor(judges.length / 2) + 1 } };
}

const le = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const pda = (seeds: (Buffer | Uint8Array)[], p: PublicKey) => PublicKey.findProgramAddressSync(seeds, p)[0];

export type LaunchArgs = {
  marketId: bigint;
  endTs: number;
  name: string;
  initialPriceBps: number;
  rule: CallRule;
  /** Outcome if the rule produces no result within GRACE_SECS of the deadline. Default: NO. */
  defaultYes?: boolean;
  fundLamports?: number;
};

export class MarkCalls {
  readonly mark: Program;
  readonly pm: Program;
  readonly pmCoder: BorshAccountsCoder;
  constructor(readonly collateral: PublicKey = DEVNET_MUSDC, markProgramId?: PublicKey) {
    const idl = { ...(markIdl as Idl), ...(markProgramId ? { address: markProgramId.toBase58() } : {}) };
    this.mark = new Program(idl as Idl, {} as never);
    this.pm = new Program(pmIdl as Idl, {} as never);
    this.pmCoder = new BorshAccountsCoder(pmIdl as Idl);
  }

  keys(marketId: bigint) {
    const market = pda([Buffer.from("market"), le(marketId)], PM_AMM_ID);
    const yes = pda([Buffer.from("yes_mint"), market.toBuffer()], PM_AMM_ID);
    const no = pda([Buffer.from("no_mint"), market.toBuffer()], PM_AMM_ID);
    return {
      marketId, market, yes, no,
      call: pda([Buffer.from("call"), le(marketId)], this.mark.programId),
      auth: pda([Buffer.from("auth"), le(marketId)], this.mark.programId),
      vault: pda([Buffer.from("vault"), market.toBuffer()], PM_AMM_ID),
      yesMeta: pda([Buffer.from("metadata"), METAPLEX_ID.toBuffer(), yes.toBuffer()], METAPLEX_ID),
      noMeta: pda([Buffer.from("metadata"), METAPLEX_ID.toBuffer(), no.toBuffer()], METAPLEX_ID),
    };
  }

  /** The PDA that owns the protocol's 20% fee account. */
  get treasury() { return pda([Buffer.from("treasury")], this.mark.programId); }

  ata(owner: PublicKey, mint = this.collateral) { return getAssociatedTokenAddressSync(mint, owner, true); }

  /** Launch: creates the pm-AMM market owned by the Mark PDA. ~0.06 SOL funds the market's rent. */
  async launch(caller: PublicKey, a: LaunchArgs) {
    const k = this.keys(a.marketId);
    // An absent optional account is passed as the program id (Anchor convention).
    const launchpadCurve = "launchpad" in a.rule ? pumpCurve(a.rule.launchpad.pumpMint) : this.mark.programId;
    return this.mark.methods
      .launchCall({
        marketId: new BN(a.marketId.toString()), endTs: new BN(a.endTs), name: a.name, initialPriceBps: a.initialPriceBps,
        rule: a.rule, defaultYes: a.defaultYes ?? null, fundLamports: new BN(a.fundLamports ?? 60_000_000),
      })
      .accountsStrict({
        caller, call: k.call, auth: k.auth, pmMarket: k.market, collateralMint: this.collateral, yesMint: k.yes, noMint: k.no, vault: k.vault,
        yesMetadata: k.yesMeta, noMetadata: k.noMeta, tokenMetadataProgram: METAPLEX_ID, pmAmmProgram: PM_AMM_ID,
        systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID, rent: SYSVAR_RENT_PUBKEY, launchpadCurve,
      })
      .instruction();
  }

  depositLiquidity(lp: PublicKey, marketId: bigint, amount: bigint) {
    const k = this.keys(marketId);
    return this.pm.methods.depositLiquidity(new BN(amount.toString())).accountsStrict({
      signer: lp, market: k.market, collateralMint: this.collateral, vault: k.vault, userCollateral: this.ata(lp),
      lpPosition: pda([Buffer.from("lp"), k.market.toBuffer(), lp.toBuffer()], PM_AMM_ID), systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction();
  }

  /** Buy or sell. Returns the token-account setup instructions plus the swap. */
  async swap(user: PublicKey, marketId: bigint, direction: "usdcToYes" | "usdcToNo" | "yesToUsdc" | "noToUsdc", amountIn: bigint, minOut: bigint): Promise<TransactionInstruction[]> {
    const k = this.keys(marketId);
    const setup = [
      createAssociatedTokenAccountIdempotentInstruction(user, this.ata(user, k.yes), user, k.yes),
      createAssociatedTokenAccountIdempotentInstruction(user, this.ata(user, k.no), user, k.no),
      createAssociatedTokenAccountIdempotentInstruction(user, this.ata(PM_AMM_DAO), PM_AMM_DAO, this.collateral),
      createAssociatedTokenAccountIdempotentInstruction(user, this.ata(k.auth), k.auth, this.collateral),
    ];
    const ix = await this.pm.methods.swap({ [direction]: {} }, new BN(amountIn.toString()), new BN(minOut.toString())).accountsStrict({
      signer: user, market: k.market, collateralMint: this.collateral, yesMint: k.yes, noMint: k.no, vault: k.vault,
      userCollateral: this.ata(user), userYes: this.ata(user, k.yes), userNo: this.ata(user, k.no),
      daoUsdc: this.ata(PM_AMM_DAO), creatorUsdc: this.ata(k.auth), tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction();
    return [...setup, ix];
  }

  /**
   * Permissionless. Price calls: `oracle` is the posted Pyth PriceUpdateV2 that is the first update
   * at or after the deadline. Launchpad calls: the result is already fixed by `observeGraduation`,
   * so `oracle` is ignored (defaults to the call account).
   */
  settle(cranker: PublicKey, marketId: bigint, oracle?: PublicKey) {
    const k = this.keys(marketId);
    return this.mark.methods.settleCall().accountsStrict({ cranker, call: k.call, auth: k.auth, pmMarket: k.market, oracle: oracle ?? k.call, pmAmmProgram: PM_AMM_ID }).instruction();
  }

  /** Permissionless, before the deadline: records that the launchpad curve of `pumpMint` completed. */
  observeGraduation(cranker: PublicKey, marketId: bigint, pumpMint: PublicKey) {
    const k = this.keys(marketId);
    return this.mark.methods.observeGraduation().accountsStrict({ cranker, call: k.call, launchpadCurve: pumpCurve(pumpMint) }).instruction();
  }

  /** A judge named at launch votes once: YES, NO or VOID ("can't tell", counts toward the default). */
  judge(judge: PublicKey, marketId: bigint, vote: Vote | boolean) {
    const k = this.keys(marketId);
    const v = typeof vote === "boolean" ? (vote ? "yes" : "no") : vote;
    return this.mark.methods.judgeCall({ [v]: {} }).accountsStrict({ judge, call: k.call, auth: k.auth, pmMarket: k.market, pmAmmProgram: PM_AMM_ID }).instruction();
  }

  /** Permissionless, from `endTs + GRACE_SECS`: resolves an unsettled call to its launch default. */
  expire(cranker: PublicKey, marketId: bigint) {
    const k = this.keys(marketId);
    return this.mark.methods.expireCall().accountsStrict({ cranker, call: k.call, auth: k.auth, pmMarket: k.market, pmAmmProgram: PM_AMM_ID }).instruction();
  }

  claimWinnings(user: PublicKey, marketId: bigint, amount: bigint) {
    const k = this.keys(marketId);
    return this.pm.methods.claimWinnings(new BN(amount.toString())).accountsStrict({
      signer: user, market: k.market, collateralMint: this.collateral, yesMint: k.yes, noMint: k.no, vault: k.vault,
      userYes: this.ata(user, k.yes), userNo: this.ata(user, k.no), userCollateral: this.ata(user), tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction();
  }

  /** Caller's fee claim: 80% to the caller, 20% to the treasury. Creates both token accounts if needed. */
  async claimFees(caller: PublicKey, marketId: bigint): Promise<TransactionInstruction[]> {
    const k = this.keys(marketId);
    const treasury = this.treasury;
    const setup = [
      createAssociatedTokenAccountIdempotentInstruction(caller, this.ata(caller), caller, this.collateral),
      createAssociatedTokenAccountIdempotentInstruction(caller, this.ata(treasury), treasury, this.collateral),
    ];
    const ix = await this.mark.methods.claimCallFees().accountsStrict({
      caller, call: k.call, auth: k.auth, feeAccount: this.ata(k.auth), destination: this.ata(caller),
      treasury, treasuryAccount: this.ata(treasury), tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction();
    return [...setup, ix];
  }

  decodeCall(data: Buffer) { return this.mark.coder.accounts.decode("call", data); }
  decodeMarket(data: Buffer) { return this.pmCoder.decode("Market", data); }
}
