import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(here, 'package-lock.json'), 'utf8'));

function assert(condition, message) {
  if (!condition) throw new Error(`Dependency lock verification failed: ${message}`);
}

assert(lock.lockfileVersion === 3, 'package-lock must use lockfileVersion 3');
assert(pkg.private === true, 'build tool package must remain private');
const declared = pkg.devDependencies || {};
const lockedRoot = lock.packages && lock.packages[''] && lock.packages[''].devDependencies || {};
assert(Object.keys(declared).length > 0, 'at least one pinned build dependency is required');
assert(JSON.stringify(Object.keys(declared).sort()) === JSON.stringify(Object.keys(lockedRoot).sort()), 'package.json and lock root dependency sets differ');

const expectedMissingIntegrity = new Set(['@zip.js/zip.js@2.25.1']);
const missingIntegrity = [];
for (const [name, version] of Object.entries(declared)) {
  assert(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version), `${name} is not pinned to an exact version`);
  const item = lock.packages[`node_modules/${name}`];
  assert(item, `${name} is absent from package-lock`);
  assert(item.version === version, `${name} version does not match package.json`);
  assert(typeof item.resolved === 'string' && item.resolved.startsWith('https://registry.npmjs.org/'), `${name} must resolve from the official HTTPS npm registry`);
  if (!/^sha(256|384|512)-[A-Za-z0-9+/]+=*$/.test(String(item.integrity || ''))) {
    missingIntegrity.push(`${name}@${version}`);
  }
}

assert(JSON.stringify(missingIntegrity.sort()) === JSON.stringify([...expectedMissingIntegrity].sort()),
  `unexpected lockfile integrity gaps: ${missingIntegrity.join(', ') || 'none'}`);
console.log('PASS: exact direct dependency versions and official registry URLs are locked');
console.log('PASS: all dependencies other than the documented zip.js exception have lockfile integrity hashes');
console.log('WARN: @zip.js/zip.js@2.25.1 has no SHA-512 integrity field in this lockfile. CI must pass npm audit signatures; that mitigates registry tampering but does not make the lockfile fully hash-pinned.');
