# TEST T1458.039 – Deployment bootstrap and bundle delivery

## Local test results

- `npm test`: PASS (139 PASS result lines; process exit code 0).
- `npm run check`: PASS.
- Apps Script syntax: 8 source files parsed individually and together; no duplicate declarations.
- UI integrity: 13 static assets are byte-identical to the V1458 baseline outside documented/approved API integration areas.
- GitHub Actions YAML: all 3 workflow files parse successfully.
- Shell syntax: every `run:` block in all 3 workflows passes `bash -n`.
- Deployment-ID parser: accepts a canonical `/exec` URL; falls back to a matching `clasp deployments` entry; fails closed when the deployment cannot be identified or URL/ID conflict.
- Backend workflow guard: confirms no pre-existing deployment ID is required for first bootstrap; existing ID/URL path updates the same deployment; first deployment information artifact is saved before post-deploy readiness verification.
- Payload verification tests: exact source-to-payload file match and tamper rejection.
- Pages readiness tests: publishing is blocked until bundle/NIST, data key, pepper and `V1458_STORE` schema are all ready.
- ZIP archive source package: no `node_modules`, `.clasp.json`, `.clasprc.json`, `.env`, live `store.json`, or `server/data` included.

## Known warning

`@zip.js/zip.js@2.25.1` has no SHA-512 `integrity` field in the checked-in `package-lock.json`. The workflows require `npm audit signatures` and fail if registry signature/provenance verification fails. This is a compensating verification, not the same as a complete lockfile integrity hash.

## Not tested in this environment

- `npm ci`, because the current execution environment cannot resolve/reach the npm registry. The GitHub-hosted Ubuntu runner will perform the real dependency install from the checked-in lockfile.
- The actual Noble bundle was not generated here; `google/V1458_NOBLE_BUNDLE.gs` is intentionally generated inside GitHub Actions and then copied into the Apps Script deployment payload. No placeholder or hand-written crypto bundle is included.
- No GitHub Actions run against the user's repository; no `clasp push` or versioned Web App deployment against the user's Google account.
- No live Google Apps Script, Sheets, Drive, browser CORS/redirect, login, file-upload, backup/restore or real-data migration test.

## Conclusion

T1458.039 removes the prior first-deployment chicken-and-egg requirement and makes generated Noble bundle inclusion a checked deployment invariant. Local source/workflow checks pass. This is a controlled deployment candidate, not a claim of a live production deployment or zero runtime defects.
