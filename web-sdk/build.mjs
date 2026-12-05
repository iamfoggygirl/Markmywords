// Bundles src/index.js (+ @solana/web3.js, resolved from the repo root node_modules) into
// ../../mmw-site/mark-sdk.js as a minified IIFE that sets window.MarkChain.
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// Program error tables (code -> message) from the IDLs, so the bundle does not carry the IDLs.
const errs = {};
for (const [k, f] of [['mark', 'mark.json'], ['pm', 'pm_amm.json']]) {
  const idl = JSON.parse(fs.readFileSync(path.resolve(here, '../sdk/src/idl', f), 'utf8'));
  errs[k] = Object.fromEntries((idl.errors || []).map((e) => [e.code, [e.name, e.msg || '']]));
}
fs.writeFileSync(path.join(here, 'src/errors.gen.json'), JSON.stringify(errs));
const out = process.env.OUT || path.resolve(here, '../../mmw-site/mark-sdk.js');
await build({
  entryPoints: [path.join(here, 'src/index.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  outfile: out,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
  banner: { js: '/* Mark devnet client (window.MarkChain). Built from oath/web-sdk. */' },
  logLevel: 'info',
});
