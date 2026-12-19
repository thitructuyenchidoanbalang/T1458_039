# Build và triển khai AES-256-GCM Noble cho V1458

## Nguyên tắc

`google/V1458_NOBLE_BUNDLE.gs` là **tệp build sinh tự động**, không phải tệp người dùng tự viết. Mã nguồn chỉ giữ `V1458_CRYPTO.gs` (wrapper) và toolchain build ghim phiên bản. Không đưa một bundle tự tạo/giả lập vào Apps Script.

## Cách triển khai đúng – không thêm tệp thủ công

Dùng workflow **Deploy V1458 backend to Google Apps Script**:

1. GitHub Actions chạy regression tests.
2. `npm ci` cài đúng toolchain từ `tools/gas-crypto-build/package-lock.json`.
3. `npm audit signatures` kiểm tra chữ ký/provenance npm.
4. `build.mjs` tạo `google/V1458_NOBLE_BUNDLE.gs` từ `@noble/ciphers` đã ghim.
5. `test-bundle.mjs` chạy NIST AES-256-GCM known-answer vector, kiểm tra tương thích Node ↔ Noble, định dạng envelope V1458 và từ chối ciphertext/AAD/tag bị sửa.
6. `validate-gas-source.mjs` kiểm tra cú pháp toàn bộ `.gs`, gồm cả bundle vừa tạo.
7. Workflow sao chép **toàn bộ** `google/*.gs` và `appsscript.json` sang `gas-src/`, xác minh bundle có mặt và SHA-256 của mọi tệp khớp byte-for-byte.
8. `clasp push` đưa bundle cùng wrapper và toàn bộ backend vào đúng Apps Script project V1458.
9. Nếu chưa có Web App deployment, workflow tự tạo deployment đầu tiên; nếu đã có ID hoặc URL, workflow cập nhật deployment đó. Không bắt buộc phải tạo deployment thủ công.
10. Workflow lấy URL/ID của deployment, lưu thành artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` và gọi `deployReadiness` để xác minh bundle thực sự được chạy bên trong Apps Script bằng NIST test vector.

**Bạn không phải tải artifact bundle về, không phải mở Apps Script để thêm `V1458_NOBLE_BUNDLE.gs` thủ công, và không phải tạo Web App deployment trước bằng tay.** Với lần chạy đầu, tải artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` để lấy Deployment ID và URL rồi lưu vào GitHub Variables; lần chạy tiếp theo workflow tự cập nhật deployment cũ. Artifact của workflow **Build V1458 GAS AES-GCM** chỉ để lưu/kiểm tra riêng, không phải bước bắt buộc của đường triển khai tự động.

## Workflow build độc lập

`Build V1458 GAS AES-GCM` chỉ build, test và upload artifact `V1458_GAS_AES_GCM_BUNDLE`. Dùng nó khi muốn xác minh riêng thư viện mật mã. Nó không thay thế workflow deploy backend.

## Script Properties

Trên Apps Script project V1458:

- `V1458_SHEET_ID`: ID spreadsheet được dùng.
- `V1458_DATA_KEY`: khóa hiện hữu của V1458 cũ khi di trú; không tạo khóa mới thay khóa cũ.
- `V1458_PEPPER`: pepper hiện hữu từ `S.meta.pepper` khi di trú.

Với hệ thống hoàn toàn mới và spreadsheet trống, chạy `v1458CaiDatDatabase()` rồi `v1458ProvisionNewInstallation()` để sinh khóa/pepper. **Không chạy provision trên kho đang chứa dữ liệu.**

Không đưa bất kỳ khóa/pepper/secret nào vào GitHub, ZIP, spreadsheet hoặc log.

## Điều kiện kiểm tra

- Sau backend deploy: workflow yêu cầu bundle tồn tại và NIST self-test PASS trong Apps Script thật.
- Trước Pages deploy: workflow yêu cầu `deployReadiness` xác nhận bundle, NIST self-test, data key, pepper và header `V1458_STORE` đều sẵn sàng.
- Vẫn phải kiểm thử đăng nhập TOTP, CRUD, Drive upload, backup/restore và di trú trên tài khoản TEST thật trước khi chuyển dữ liệu production.
