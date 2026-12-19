# TEST REPORT – T1458.038

## Local verification

- `npm run check`: PASS.
  - Legacy Node reference server syntax: PASS.
  - All Google Apps Script `.gs` files parse individually and together without duplicate declarations: PASS.
  - 13 static UI assets are byte-identical to the V1458 reference set: PASS.
  - Forbidden runtime/private files are absent from the source package: PASS.
- `npm test`: PASS.
  - 133 explicit `PASS:` assertions across the configured test scripts.
  - 0 `FAIL:` lines.
  - 1 documented warning remains: `@zip.js/zip.js@2.25.1` does not have a SHA-512 `integrity` field in the npm lockfile. CI requires npm registry signature/provenance verification, but this is not equivalent to a complete lockfile integrity hash.

## Regression coverage for the seven reported defects

1. QR personal check-in requires Secretary or `attendance_edit`; `activities_edit` alone is insufficient.
2. Legacy import rejects `__proto__`, `prototype`, `constructor`, empty keys, and control-character map keys.
3. `colGet()` uses own-property lookup; inherited keys are not treated as records.
4. `defang()` and Drive offload create null-prototype dictionary objects and preserve hostile-looking keys as inert own data.
5. Drive side effects are deferred until after business validation; newly-created files are registered immediately for rollback; failed pre-commit writes and failed privacy checks are handled explicitly.
6. `apiSync` reports per-item `applied`, `rejected`, `warnings`, and `partial` outcomes; later ancillary failures do not misreport an already-committed record as rejected.
7. M1 QR `expiresAt` converts epoch seconds to JavaScript milliseconds using `exp * 1000`.

## Additional test added in T1458.038

`tests/drive_offload_rollback.test.cjs` verifies that a Drive file is registered immediately after `createFile()` and that a failure in both privacy verification and immediate trash cleanup returns an explicit `DRIVE_FILE_PRIVACY_ROLLBACK_FAILED` error while retaining operation- and transaction-level rollback references.

## Test boundary

The suite uses Node-based mocks for Google Apps Script, Sheets, Drive, and crypto. It does not prove the behavior of the user's live Google project. Before production, run GitHub Actions and the documented Apps Script diagnostics against a separate test spreadsheet and Drive folder, then verify QR, import, rollback, and account permissions in a real browser.
