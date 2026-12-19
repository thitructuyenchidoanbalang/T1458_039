# Sửa lỗi sau rà soát T1458.039 (chạy thử CI thật trên Linux x64, Node 22)

Bốn lỗi sẽ làm GitHub Actions đỏ ngay bước đầu, đã sửa và kiểm chứng:

1. `tools/gas-crypto-build/package.json`: thiếu script `verify-lock`. Cả 3 workflow chạy `npm run verify-lock` trong thư mục này nên lỗi "Missing script". Đã thêm script.
2. `tools/gas-crypto-build/build.mjs`: esbuild 0.28.2 không chấp nhận `--sourcemap=false`. Đã bỏ cờ (mặc định không tạo sourcemap).
3. `tools/gas-crypto-build/test-bundle.mjs`: 3 assertion tamper so regex với message, trong khi mã lỗi nằm ở thuộc tính `code`. Đã đổi sang kiểm tra `e.code === 'DATA_DECRYPT_FAILED'` (cùng cách `tests/crypto_wrapper.mock.test.cjs`).
4. `tests/zipjs_real_smoke.mjs`: import `@zip.js/zip.js` theo tên gói nhưng gói cài trong `tools/gas-crypto-build/node_modules`. Đã import theo đường dẫn tới bản đã ghim.

Kết quả sau sửa: npm ci, verify-lock, build bundle Noble (9,4 KB), test NIST + tamper, zip.js smoke, validate-gas-source, verify-gas-payload, `npm test` (139 PASS), `npm run check`, build-pages đều PASS.
Chưa chạy được ở đây: `npm audit signatures` (sandbox không gọi được endpoint), và mọi thứ cần tài khoản Google/GitHub thật.

5. `.github/workflows/deploy-apps-script.yml` và `tests/github_workflow_guard.test.cjs`: workflow ghim `@google/clasp@3.5.0` nhưng phiên bản này không tồn tại trên npm (E404; bản mới nhất khi kiểm tra là 3.4.1). Đã đổi sang `3.4.1`.
