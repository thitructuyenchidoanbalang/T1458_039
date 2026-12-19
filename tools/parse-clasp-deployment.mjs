import fs from 'node:fs';

const [deployLogPath, deploymentListPath, expectedDescription] = process.argv.slice(2);
if (!deployLogPath || !deploymentListPath || !expectedDescription) {
  throw new Error('Usage: node tools/parse-clasp-deployment.mjs <deploy-log> <deployments-log> <expected-description>');
}
const deployLog = fs.existsSync(deployLogPath) ? fs.readFileSync(deployLogPath, 'utf8') : '';
const listLog = fs.existsSync(deploymentListPath) ? fs.readFileSync(deploymentListPath, 'utf8') : '';
const allOutput = `${deployLog}\n${listLog}`;

const urlMatches = [...allOutput.matchAll(/https:\/\/script\.google\.com\/macros\/s\/([A-Za-z0-9_-]{20,})\/exec/g)];
let deploymentId = urlMatches.at(-1)?.[1] || '';
const matchingLines = allOutput.split(/\r?\n/).filter(line => line.includes(expectedDescription));
const candidates = new Set();
for (const line of matchingLines) {
  for (const match of line.matchAll(/(?:^|[^A-Za-z0-9_-])([A-Za-z0-9_-]{30,})(?=$|[^A-Za-z0-9_-])/g)) {
    candidates.add(match[1]);
  }
}
if (!deploymentId && candidates.size === 1) deploymentId = [...candidates][0];
if (deploymentId && candidates.size === 1 && !candidates.has(deploymentId)) {
  throw new Error('The Web App URL conflicts with the deployment ID listed for the expected description.');
}

if (!/^[A-Za-z0-9_-]{20,}$/.test(deploymentId)) {
  throw new Error('Could not safely identify the Web App deployment ID from clasp output. Check the deploy log and `clasp deployments`; no URL was guessed.');
}
const webAppUrl = `https://script.google.com/macros/s/${deploymentId}/exec`;
const reportedUrl = urlMatches.at(-1)?.[0];
if (reportedUrl && reportedUrl !== webAppUrl) {
  throw new Error('The deployment URL and deployment ID parsed from clasp output do not match.');
}
process.stdout.write(`deployment_id=${deploymentId}\nweb_app_url=${webAppUrl}\n`);
