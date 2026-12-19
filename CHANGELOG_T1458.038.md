# CHANGELOG – T1458.038

## Fixed

1. Restored strict member-QR check-in authorization: Secretary or explicit `attendance_edit` only; `activities_edit` no longer grants this action.
2. Rejected prototype-sensitive imported map keys and unsafe collection IDs.
3. Changed database lookup to own-property-only access and normalized persistent dictionaries to null-prototype maps.
4. Made `defang()` and Drive offload prototype-safe.
5. Deferred attachment creation until after business validation, registered Drive files immediately after creation, and added explicit rollback/error reporting for privacy-check failures.
6. Made `apiSync` return accurate per-item partial results instead of hiding partial success behind one generic error.
7. Corrected M1 QR expiry metadata from epoch seconds to JavaScript milliseconds using `exp * 1000`.

## Tests

- Added `tests/drive_offload_rollback.test.cjs` for immediate rollback registration and explicit handling when privacy verification and trash cleanup both fail.
- Expanded hidden-bug, QR, database, and end-to-end business tests.
- `npm run check`: PASS.
- `npm test`: PASS (all configured test commands exit 0).

## Limitations

All Google service tests remain local test doubles. A real Apps Script deployment, Sheet, Drive, and GitHub Actions run is still required before production use.
