import { PublicKey } from "@solana/web3.js";

export const PYTH_RECEIVER_ID = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
export const TOKEN_2022_PROGRAM_ID = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");

const u64le = (n: bigint | number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

export const pdas = (programId: PublicKey) => ({
  config: () => PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0],
  currency: (mint: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("currency"), mint.toBuffer()], programId)[0],
  market: (creator: PublicKey, marketId: bigint | number) =>
    PublicKey.findProgramAddressSync([Buffer.from("market"), creator.toBuffer(), u64le(marketId)], programId)[0],
  coinMint: (nonce: bigint | number) =>
    PublicKey.findProgramAddressSync([Buffer.from("mint"), u64le(nonce)], programId)[0],
  pot: (market: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from("pot"), market.toBuffer()], programId)[0],
  profile: (wallet: PublicKey) =>
    PublicKey.findProgramAddressSync([Buffer.from("profile"), wallet.toBuffer()], programId)[0],
});

export const pumpCurve = (pumpMint: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), pumpMint.toBuffer()], PUMP_PROGRAM_ID)[0];

/** Search for coin-mint nonces whose address ends with `suffix` (the vanity pool grinder, JS version). */
export function grindNonces(programId: PublicKey, suffix: string, count: number, start = 0n): bigint[] {
  const found: bigint[] = [];
  for (let n = start; found.length < count; n++) {
    const [addr] = PublicKey.findProgramAddressSync([Buffer.from("mint"), u64le(n)], programId);
    if (addr.toBase58().endsWith(suffix)) found.push(n);
  }
  return found;
}
