# AUDIT T1458.039 – Quy trình triển khai V1458

## Phạm vi rà soát

Rà soát gói T1458.038 và quy trình tự động đưa backend Google Apps Script cùng website GitHub Pages vào hoạt động. Trọng tâm là vấn đề bundle `V1458_NOBLE_BUNDLE.gs` và việc bootstrap Web App deployment lần đầu.

## Phát hiện và xử lý

1. **Không có bundle sinh sẵn trong ZIP nguồn:** đây là build output, không phải mã nguồn. Không tạo tệp giả hay tự viết lại AES-GCM. Backend workflow cài toolchain từ lockfile, build Noble bundle, chạy NIST known-answer test, kiểm thử tương thích Node/V1458 và kiểm thử tamper, rồi mới copy toàn bộ `.gs` vào payload.
2. **Payload triển khai:** `tools/verify-gas-payload.mjs` kiểm tra bundle có mặt, manifest V8/Web App hợp lệ và so sánh SHA-256 của các tệp `.gs` cùng manifest giữa source `google/` và payload `gas-src/` trước `clasp push`.
3. **Bootstrap deployment lần đầu:** trước đây workflow yêu cầu `V1458_GAS_DEPLOYMENT_ID`/`V1458_GAS_WEB_APP_URL` phải có sẵn, gây vòng lặp vì lần đầu chưa có deployment ID. Workflow mới cho phép cả hai biến vắng mặt, tạo versioned Web App deployment đầu tiên bằng `clasp deploy`, rồi xác định ID/URL qua output hoặc `clasp deployments`.
4. **Kiểm tra deployment ID:** `tools/parse-clasp-deployment.mjs` chỉ chấp nhận ID phù hợp định dạng và URL `/exec` chính xác; nếu URL trong output xung đột với ID ở danh sách deployment, quy trình fail-closed.
5. **Lưu thông tin deployment:** workflow tạo artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` và Summary chứa URL/ID. Quản trị viên lưu hai giá trị thành GitHub repository Variables để lần deploy sau cập nhật cùng một URL. Nếu cấu hình URL mà thiếu ID, workflow suy ra ID từ URL; nếu cả hai cấu hình không khớp, workflow dừng trước khi push.
6. **Readiness gate:** sau khi deploy backend, workflow gọi `deployReadiness` và xác nhận bundle/NIST chạy được trong Apps Script. GitHub Pages workflow chỉ build/xuất bản khi bundle, khóa dữ liệu, pepper và schema `V1458_STORE` đều sẵn sàng.

## Tệp chính đã sửa/thêm

- `.github/workflows/deploy-apps-script.yml`
- `tools/parse-clasp-deployment.mjs`
- `tests/parse_clasp_deployment.test.mjs`
- `tests/github_workflow_guard.test.cjs`
- `package.json`
- `GOOGLE_GITHUB_DEPLOYMENT.md`
- `README_BUILD_AES_GCM_GITHUB.md`
- `README.md`
- `docs/T1458.039.md`
- `VERSION.txt`

## Giới hạn chưa thể xác nhận trong môi trường này

- Không thể tải/cài npm dependencies do registry không truy cập được trong môi trường làm việc; vì vậy không sinh `google/V1458_NOBLE_BUNDLE.gs` thật trong gói source. GitHub Actions sẽ build tệp này và `verify-gas-payload.mjs` sẽ từ chối deploy nếu nó thiếu hoặc không khớp payload.
- Chưa có quyền vào repository GitHub, Secrets/Variables, project Apps Script, Spreadsheet hoặc Drive thực của người dùng; không chạy được `clasp push`, versioned deploy hay kiểm thử web app trực tiếp.
- Bundle được tạo tự động trong GitHub Actions. Người dùng không cần thêm bundle thủ công. Lần deploy đầu tạo artifact chứa ID/URL; người quản trị lưu hai giá trị đó vào repository Variables một lần.
- Quyền OAuth/authorization của Apps Script có thể cần chủ project cấp lần đầu trong Apps Script Editor. Nếu endpoint readiness không chạy do chưa cấp quyền, cấp quyền và chạy lại backend workflow; không tạo deployment trùng bằng tay.
- HttpOnly cookie vẫn không thể cấp từ Apps Script ContentService; đây là giới hạn kiến trúc đã nêu trong tài liệu.

## Đánh giá

T1458.039 cải thiện đường triển khai và loại bỏ bước tạo deployment thủ công trước khi chạy workflow. Kiểm thử cục bộ không thay thế lần chạy đầu tiên trên tài khoản Google/GitHub thực tế. Không tuyên bố production-ready trước khi hai workflow GitHub và probe Google thật đều xanh.
