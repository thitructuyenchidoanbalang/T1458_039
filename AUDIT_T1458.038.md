# AUDIT T1458.038 – Verification of seven hidden defects

## Findings and fixes

| # | Finding in T1458.037 | T1458.038 treatment | Verification |
|---:|---|---|---|
| 1 | `activities_edit` could authorize personal QR check-in | Server-side check now requires Secretary or explicit `attendance_edit`; aligns with legacy Node backend | QR source regression test |
| 2 | Imported maps accepted `__proto__` and other reserved IDs | Import validator rejects `__proto__`, `prototype`, `constructor`, empty/control-character keys across all persisted maps and collection IDs | Hostile JSON/import regression tests |
| 3 | `colGet()` could resolve inherited object properties | Uses `hasOwnProperty.call`; database maps normalized to null-prototype objects | Runtime database mock tests for `constructor`, `toString`, `__proto__` |
| 4 | `defang()` could assign untrusted keys into ordinary objects | Recursive normalized dictionaries use `Object.create(null)`; Drive offload does the same | Hostile JSON prototype test |
| 5 | Drive attachments could be created before record validation and left orphaned | Offload is deferred until business validation passes; new files are registered immediately; pre-commit failures clean up; privacy cleanup failures are explicit | Mixed-batch, failed Sheets commit, and Drive privacy-cleanup failure tests |
| 6 | Batch sync could partially write but return an undifferentiated error | Per-operation error isolation; explicit `applied`, `rejected`, `warnings`, `partial` results; committed records are not reported as rejected | Mixed success/failure and post-commit warning tests |
| 7 | QR `expiresAt` seconds were multiplied by 60,000 | Corrected conversion to `exp * 1000` | QR expiry regression test |

## Additional hardening during this release

- `offload()` registers each newly-created Drive file before privacy verification, so even a privacy-check failure remains visible to rollback.
- If immediate cleanup itself fails, the error code is `DRIVE_FILE_PRIVACY_ROLLBACK_FAILED`, with cleanup details attached; the global transaction tracker retains the file for another rollback attempt.

## Residual risks / not established by local tests

- Google Apps Script, Google Sheets, Google Drive permissions, and the user's live deployment were not exercised in this environment.
- AES-GCM behavior in these mocks uses Node crypto; the built Noble bundle still requires a successful GitHub Actions build and Apps Script self-test.
- Drive rollback is best-effort if Google Drive itself refuses `setTrashed`; the error is now explicit, but code cannot guarantee deletion when the provider rejects the operation.
- This release does not remove the platform limitation around `HttpOnly` cookies or the Apps Script ZIP decompression model.
