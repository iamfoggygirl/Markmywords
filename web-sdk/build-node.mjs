// Server copy of the Mark client for Vercel functions (web/api/_mark.mjs): same source, ESM for Node.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
await build({
  entryPoints: [path.join(here, 'src/index.js')], bundle: true, minify: true, format: 'esm', platform: 'node', target: ['node18'],
  outfile: path.resolve(here, '../web/api/_mark.mjs'), legalComments: 'none', define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'warning',
});
