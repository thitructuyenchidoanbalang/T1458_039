import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../..');
const outfile = path.join(projectRoot, 'google', 'V1458_NOBLE_BUNDLE.gs');
const binary = path.join(here, 'node_modules', '@esbuild', 'linux-x64', 'bin', 'esbuild');

// Build is deliberately pinned to the Ubuntu x64 GitHub Actions runner. The exact
// platform binary is locked in package-lock.json; no floating esbuild installer is used.
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('V1458 crypto bundle must be built on the pinned Linux x64 GitHub Actions runner.');
}
if (!fs.existsSync(binary)) {
  throw new Error('Pinned @esbuild/linux-x64 binary is missing. Run npm ci in tools/gas-crypto-build.');
}

execFileSync(binary, [
  path.join(here, 'entry.js'),
  '--bundle',
  '--format=iife',
  '--global-name=V1458NobleBundle',
  '--platform=browser',
  '--target=es2020',
  `--outfile=${outfile}`,
  '--minify',
  '--tree-shaking=true',
  '--legal-comments=none',
  '--log-level=info'
], { stdio: 'inherit' });

if (!fs.existsSync(outfile) || fs.statSync(outfile).size < 1000) {
  throw new Error('Generated Noble Apps Script bundle is missing or unexpectedly small.');
}
console.log('Created Apps Script bundle:', outfile);
