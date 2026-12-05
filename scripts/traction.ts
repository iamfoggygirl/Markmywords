/**
 * Traction report for Mark on Solana devnet: the same numbers as the site's #stats page.
 *
 *   npx tsx scripts/traction.ts                 # prints the report and writes docs/traction.md
 *   npx tsx scripts/traction.ts --no-write      # print only
 *   npx tsx scripts/traction.ts --snapshot web/stats-snapshot.json
 *
 * It does not re-implement anything: it loads the site's own web/devnet.js and web/stats.js into a
 * sandbox and calls MarkStats.collect(), so the decoder, the swap parsing and the fee arithmetic are
 * byte-for-byte the code that runs in the browser. Read-only; needs no keys.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = path.join(root, 'web');
const args = process.argv.slice(2);
const write = !args.includes('--no-write');
const snapIdx = args.indexOf('--snapshot');
const snapshotPath = snapIdx >= 0 ? path.resolve(args[snapIdx + 1]) : null;

type Manifest = {
  markets: { id: string; title: string; category?: string }[];
  test?: { creators?: string[]; seedCutoff?: string; ids?: string[] };
};
const man: Manifest = JSON.parse(fs.readFileSync(path.join(web, 'devnet-markets.json'), 'utf8'));
const MANM = new Map(man.markets.map((m) => [String(m.id), m]));

/** Same rule as isTestCall in web/app.js. */
function isTestCall(c: { marketId: bigint; caller: string }): boolean {
  const id = String(c.marketId), t = man.test || {};
  if (MANM.has(id)) return false;
  if ((t.ids || []).includes(id)) return true;
  const cut = Date.parse(t.seedCutoff || '');
  if (!(cut > 0) || !(t.creators || []).includes(c.caller)) return false;
  return Number(BigInt(id) >> 16n) < cut;
}

const sandbox: Record<string, unknown> = {
  fetch, atob, TextDecoder, console, setTimeout, Promise, Date, JSON, Math, BigInt, Uint8Array, DataView,
  Set, Map, WeakMap, Object, Array, Number, String, Error, TypeError, RegExp,
};
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const f of ['devnet.js', 'stats.js']) vm.runInContext(fs.readFileSync(path.join(web, f), 'utf8'), sandbox, { filename: f });
const MarkStats = sandbox.MarkStats as { TEAM: string[]; collect(o: unknown): Promise<any> };

// The team list is hardcoded in web/stats.js (public keys only), so site and script can never disagree.
const team = new Set(MarkStats.TEAM);
const ex = (kind: string, id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
const usd = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = (k: string) => k.slice(0, 4) + '…' + k.slice(-4);

let last = -1;
const s = await MarkStats.collect({
  isTest: isTestCall,
  meta: (c: { marketId: bigint }) => MANM.get(String(c.marketId)) || null,
  onProgress: (d: number, n: number) => { const p = n ? Math.floor((d / n) * 10) : 0; if (p !== last) { last = p; process.stderr.write(`parsing ${d}/${n}\r`); } },
});
process.stderr.write('\n');

const when = new Date(s.at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const lines: string[] = [];
lines.push('# Traction on Solana devnet', '');
lines.push(`Generated ${when} by \`npx tsx scripts/traction.ts\`, read-only from \`https://api.devnet.solana.com\`. The site's [#stats page](https://markmywords.xyz/#stats) runs the same code (\`web/stats.js\`) live in the browser.`, '');
const u = s.users, t = s.team;
lines.push('Mark is a hackathon build on devnet with test USDC (mUSDC). Every number below is on-chain and linked. Headline numbers count only wallets that are not ours: every wallet the Mark team controls is hardcoded in `web/stats.js` and its activity is reported on a separate line.', '');
lines.push('## Headline (users only)', '');
lines.push('| Metric | Users | Team and test activity, excluded |', '|---|---|---|');
lines.push(`| Unique wallets | **${u.wallets}** | ${t.wallets} |`);
lines.push(`| Traders | ${u.traders} | ${t.traders} |`);
lines.push(`| Trades (pm-AMM swaps) | **${u.trades}** | ${t.trades} |`);
lines.push(`| Volume (USDC leg, gross) | **${usd(u.volume)}** | ${usd(t.volume)} |`);
lines.push(`| pm-AMM fees generated (2%) | **${usd(u.fees)}** | ${usd(t.fees)} |`);
lines.push(`| to the Predict DAO (50%) | ${usd(u.daoFees)} | ${usd(t.daoFees)} |`);
lines.push(`| to callers (80% of the call's 50%) | ${usd(u.callerFees)} | ${usd(t.callerFees)} |`);
lines.push(`| to the Mark treasury, accrued (20% of the call's 50%) | ${usd(u.protocolAccrued)} | ${usd(t.protocolAccrued)} |`);
lines.push(`| Liquidity seeded | ${usd(u.liquidity)} | ${usd(t.liquidity)} |`);
lines.push(`| Markets launched | ${u.launched} | ${t.launched} |`, '');
lines.push(`All markets: ${s.launched} launched, ${s.settled} settled, ${s.open} open, ${s.awaiting} awaiting a result. ${s.transactions} transactions parsed.`, '');
lines.push(`Mark treasury balance (claimed, on-chain, from all activity): ${usd(s.treasuryBalance)} ([${short(s.treasuryAccounts[0] || s.treasury)}](${ex('address', s.treasuryAccounts[0] || s.treasury)})).`, '');
lines.push(`Programs: Mark [\`${s.program}\`](${ex('address', s.program)}), pm-AMM [\`${s.pmAmm}\`](${ex('address', s.pmAmm)}). Treasury PDA \`["treasury"]\`: [\`${s.treasury}\`](${ex('address', s.treasury)}).`, '');
lines.push('## Markets by volume', '');
lines.push('| # | Market | Status | User trades | User volume | Team and test trades | Team and test volume | Call | pm-AMM market |', '|---|---|---|---|---|---|---|---|---|');
s.top.forEach((m: any, i: number) => {
  lines.push(`| ${i + 1} | ${m.title.replace(/\|/g, '\\|')}${m.test ? ' *(test)*' : ''} | ${m.status} | ${m.trades} | ${usd(m.volume)} | ${m.teamTrades} | ${usd(m.teamVolume)} | [${short(m.call)}](${ex('address', m.call)}) | [${short(m.market)}](${ex('address', m.market)}) |`);
});
lines.push('', '## Daily', '', '| Day (UTC) | User trades | User volume | Users | Team and test trades | Team and test volume |', '|---|---|---|---|---|---|');
s.daily.forEach((d: any) => lines.push(`| ${d.day} | ${d.trades} | ${usd(d.volume)} | ${d.wallets} | ${d.teamTrades} | ${usd(d.teamVolume)} |`));
lines.push('', '## Team and test wallets', '', 'Excluded from every headline number above; their activity is the right-hand column.', '');
[...team].forEach((w) => lines.push(`- [\`${w}\`](${ex('address', w)})`));
lines.push('', '## Method', '');
lines.push('1. `getProgramAccounts` on the Mark program returns every `Call`; each names its pm-AMM `Market`.');
lines.push('2. `getSignaturesForAddress` on every market returns every transaction that touched it; failed ones are skipped.');
lines.push('3. Each pm-AMM `swap` instruction (top level or CPI) is decoded from its data. Volume is the gross USDC leg: `amount_in` for buys, the drop in the market vault for sells. YES↔NO conversions are trades with no USDC leg.');
lines.push('4. Fees apply the pm-AMM rule `floor(volume × 200 / 10000)`, then the on-chain splits: half (rounded down) to the Predict DAO, the rest to the call\'s authority PDA, of which `claim_call_fees` pays 20% (rounded down) to the treasury and the rest to the caller.');
lines.push('5. Unique wallets are the fee payers of those transactions plus every caller. A swap belongs to the team bucket when its fee payer is on the team list.');
lines.push('', 'Cross-check: unclaimed fee balances of every call authority PDA plus claimed amounts (treasury balance ÷ 0.2) equal the computed creator half.');
const md = lines.join('\n') + '\n';

console.log(md);
if (write) fs.writeFileSync(path.join(root, 'docs', 'traction.md'), md);
if (snapshotPath) fs.writeFileSync(snapshotPath, JSON.stringify(s));
