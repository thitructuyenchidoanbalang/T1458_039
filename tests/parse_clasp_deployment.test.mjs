import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1458-clasp-parse-'));
const deployLog = path.join(dir, 'deploy.log');
const listLog = path.join(dir, 'deployments.log');
const helper = path.join(root, 'tools/parse-clasp-deployment.mjs');
const label = 'V1458-PRODUCTION-WEBAPP';
const id = 'AKfycbxV1458DeploymentId0123456789012345678901234567890';
try {
  fs.writeFileSync(deployLog, `Created deployment.\nhttps://script.google.com/macros/s/${id}/exec\n`);
  fs.writeFileSync(listLog, 'Found 1 deployment.\n');
  let result = spawnSync(process.execPath, [helper, deployLog, listLog, label], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`deployment_id=${id}`));
  assert.match(result.stdout, new RegExp(`web_app_url=https://script\\.google\\.com/macros/s/${id}/exec`));

  fs.writeFileSync(deployLog, 'Deployment created. URL not printed by this CLI version.\n');
  fs.writeFileSync(listLog, `Found 1 deployment.\n- ${id} @12 - ${label}\n`);
  result = spawnSync(process.execPath, [helper, deployLog, listLog, label], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`deployment_id=${id}`));

  fs.writeFileSync(deployLog, `Created deployment ${id} for ${label}.\n`);
  fs.writeFileSync(listLog, 'Deployments list temporarily unavailable.\n');
  result = spawnSync(process.execPath, [helper, deployLog, listLog, label], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`deployment_id=${id}`));

  fs.writeFileSync(deployLog, 'Deployment details unavailable.\n');
  fs.writeFileSync(listLog, `Found 2 deployments.\n- ${id} @12 - OTHER-WEBAPP\n`);
  result = spawnSync(process.execPath, [helper, deployLog, listLog, label], { encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'must fail closed if expected deployment cannot be identified');

  const differentId = 'AKfycbxAnotherDeploymentId0123456789012345678901234567890';
  fs.writeFileSync(listLog, `Found 1 deployment.\n- ${differentId} @12 - ${label}\n`);
  fs.writeFileSync(deployLog, `https://script.google.com/macros/s/${id}/exec\n`);
  result = spawnSync(process.execPath, [helper, deployLog, listLog, label], { encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'must fail closed if clasp URL conflicts with deployment-list ID');
  console.log('PASS: clasp deployment URL parsing, matching deployment-ID discovery and conflict rejection');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
