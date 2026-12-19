# V1458 – triển khai GitHub Pages + Google Apps Script + Sheets + Drive

Tài liệu này mô tả cấu hình triển khai của bộ mã hiện tại. Không chạy triển khai production khi chưa có bản sao lưu dữ liệu Node V1458, `BALANG_DATA_KEY` cũ và kết quả kiểm thử AES-GCM thật.

## Kiến trúc

- GitHub Pages: xuất bản giao diện V1458 tĩnh, PWA và tài nguyên.
- Google Apps Script V8: nhận POST `text/plain` tại `doPost(e)`, chạy 28 hành động API nghiệp vụ và xác thực hai bước TOTP.
- Google Sheets: bảng `V1458_STORE`, giữ các bản ghi đã mã hóa AES-256-GCM, chia chunk dưới giới hạn ký tự mỗi ô.
- Google Drive: thư mục riêng chứa tệp đính kèm mã hóa và bản sao lưu bảng tính + tệp đính kèm.
- Node.js chỉ dùng trong GitHub Actions để kiểm tra/build; không phải máy chủ website.

## Manifest và quyền triển khai

`google/appsscript.json` đã cấu hình `webapp.executeAs = USER_DEPLOYING` và `webapp.access = ANYONE_ANONYMOUS`. Cấu hình này cho phép người chưa đăng nhập Google mở giao diện website; Apps Script chạy bằng tài khoản đã triển khai để truy cập Sheets/Drive. Quyền riêng tư của dữ liệu được thực thi tại API, không dựa vào Google login.

## GitHub Actions và thứ tự triển khai

Bật GitHub Pages với nguồn **GitHub Actions**. Hai repository variables dưới đây được tạo sau lần deploy Apps Script đầu tiên:

- `V1458_GAS_WEB_APP_URL`: URL `/exec` của Web App Apps Script V1458.
- `V1458_GAS_DEPLOYMENT_ID`: ID deployment Web App cần cập nhật (workflow có thể suy ra từ URL nếu biến này chưa được đặt).

Tạo repository secrets:

- `CLASPRC_JSON`: toàn bộ nội dung tệp `~/.clasprc.json` dùng cho clasp.
- `CLASP_JSON`: nội dung `.clasp.json` trỏ đúng `scriptId` của dự án Apps Script V1458 chuyên biệt.

### Backend: tự build bundle rồi tự đưa lên Apps Script

Chạy workflow **Deploy V1458 backend to Google Apps Script** trên nhánh `main`. Workflow làm theo đúng thứ tự:

1. Chạy regression tests và kiểm tra cú pháp.
2. `npm ci` cài dependency đã ghim trong lockfile.
3. Xác minh npm registry signatures/provenance.
4. Build `google/V1458_NOBLE_BUNDLE.gs` từ `@noble/ciphers`.
5. Chạy NIST AES-256-GCM, Node interoperability và tamper tests với bundle thật.
6. Kiểm tra cú pháp toàn bộ Apps Script source.
7. Sao chép tất cả `google/*.gs` (bao gồm bundle vừa build) cùng `appsscript.json` vào `gas-src/`.
8. So sánh SHA-256 để xác minh payload triển khai giống hệt source.
9. Chạy `clasp push`, tạo version và cập nhật Web App deployment.
10. Gọi endpoint `deployReadiness` để xác nhận bundle thực sự chạy được trong Apps Script.

**Không phải thêm `V1458_NOBLE_BUNDLE.gs` thủ công.** Tệp này được tạo trong cùng workflow, đưa vào payload và push lên Apps Script trước khi kiểm tra readiness. File `.gs` được ignore khỏi Git vì đó là build output tái tạo được.

Workflow **Build V1458 GAS AES-GCM** riêng chỉ tạo artifact phục vụ kiểm tra; không phải bước người dùng phải chạy trước workflow deploy backend.

> `clasp push --force` thay thế toàn bộ mã trong Apps Script project được chỉ định. Chỉ trỏ `CLASP_JSON` tới project riêng dành cho V1458; tuyệt đối không dùng project V143 hoặc project đang vận hành ứng dụng khác. Workflow deploy backend chỉ nhận nhánh `main` và được tuần tự hóa để tránh hai lần deploy chồng nhau.

### Pages: chặn xuất bản nếu backend chưa sẵn sàng

Workflow **Deploy V1458 website to GitHub Pages** kiểm tra `deployReadiness` trước khi dựng `_site/`. Nó chỉ xuất bản khi Apps Script xác nhận đồng thời:

- Bundle Noble đã có và chạy NIST self-test đạt.
- Data key hợp lệ và pepper đã cấu hình.
- Bảng `V1458_STORE` tồn tại, đúng header.

Nếu backend chưa sẵn sàng, Pages workflow dừng và giữ nguyên website đang được xuất bản; không đưa giao diện mới trỏ vào backend chưa hoạt động.

### Bootstrap lần đầu – không cần tạo deployment thủ công

1. Chuẩn bị hai GitHub Secrets `CLASPRC_JSON`, `CLASP_JSON` trỏ đúng Apps Script project V1458 chuyên biệt; bật Apps Script API trong tài khoản Google.
2. Chạy workflow **Deploy V1458 backend to Google Apps Script** trên nhánh `main`. Nếu chưa có `V1458_GAS_DEPLOYMENT_ID`/`V1458_GAS_WEB_APP_URL`, workflow tự tạo versioned Web App deployment đầu tiên, đọc deployment ID và URL từ kết quả `clasp`, rồi gọi endpoint readiness để kiểm tra bundle/NIST.
3. Tải artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` trong lần chạy workflow. Tạo hai GitHub Variables theo đúng tên và giá trị trong tệp `V1458_DEPLOYMENT_INFO.txt`. Các lần deploy sau sẽ cập nhật đúng deployment hiện tại và giữ nguyên URL.
4. Mở Apps Script project, thiết lập Script Properties và cấp quyền OAuth cho chủ dự án bằng cách chạy hàm thiết lập phù hợp. Với hệ thống mới hoàn toàn, thực hiện khởi tạo ở mục dưới; nếu di trú dữ liệu cũ, phải dùng đúng khóa và pepper cũ, không chạy provision tạo khóa mới.
5. Khi `deployReadiness` báo đủ điều kiện production, chạy workflow **Deploy V1458 website to GitHub Pages**. Pages workflow sẽ tự dừng nếu backend chưa sẵn sàng.

Nếu lần đầu workflow tạo deployment thành công nhưng bước probe thất bại do project chưa được chủ tài khoản cấp quyền OAuth, mã nguồn và deployment vẫn đã được đẩy lên; mở Apps Script Editor, cấp quyền cho project bằng hàm thiết lập đúng, sau đó chạy lại backend workflow để xác minh. Không tạo deployment thứ hai bằng tay.

## Khởi tạo một dự án mới (chỉ cho hệ thống mới hoàn toàn)

1. Tạo một Google Spreadsheet riêng cho V1458.
2. Tạo một Apps Script project riêng; bật Apps Script API trong phần cài đặt tài khoản Google, liên kết đúng `scriptId` vào `.clasp.json`.
3. Thêm Script Property `V1458_SHEET_ID` bằng ID bảng tính.
4. Sau khi backend workflow đã build, push bundle và deployReadiness báo bundle/NIST self-test đạt, chạy `v1458CaiDatDatabase()`.
5. Chỉ khi trang `V1458_STORE` trống hoàn toàn, chạy `v1458ProvisionNewInstallation()`. Cất mã `setupKey` được trả về ở nơi an toàn; mã này chỉ dùng một lần. Khóa dữ liệu và pepper được lưu trong Script Properties.
6. Workflow backend đã tạo versioned Web App theo manifest (`USER_DEPLOYING`, `ANYONE_ANONYMOUS`); không tạo deployment thứ hai bằng tay. Chạy `v1458CaiDatTacVuDinhKy()` để cài sao lưu hằng ngày và xử lý thông báo định kỳ.
7. Đặt URL `/exec` vào GitHub repository variable `V1458_GAS_WEB_APP_URL` (và `V1458_GAS_DEPLOYMENT_ID` nếu muốn ghim tường minh), chạy workflow GitHub Pages, rồi kiểm tra `/exec?action=health` và thử API thực tế từ website.

## Di trú dữ liệu V1458 đang sử dụng

Không dùng quy trình khởi tạo mới ở trên để thay dữ liệu đang có. Phải sao lưu đầy đủ `server/data/` của máy chủ V1458 cũ, bao gồm:

- `server/data/store.json`.
- Toàn bộ `server/data/files/`.
- `BALANG_DATA_KEY` hiện tại từ kho bí mật của máy chủ.

Tạo một ZIP riêng, giữ nguyên đường dẫn `server/data/store.json` và `server/data/files/<32-hex-id>`, tải ZIP lên Google Drive ở chế độ riêng tư. Trên Apps Script project V1458 đích, cấu hình `V1458_DATA_KEY` bằng đúng `BALANG_DATA_KEY` cũ. Không tạo khóa mới. Sau khi AES-GCM bundle thật được nạp, chạy `v1458XemTruocDiTruDuLieuCu(archiveFileId)`. Chỉ khi số lượng bản ghi/tệp hiển thị đúng mới chạy thủ công `v1458NhapDuLieuCuTuZip(archiveFileId, 'IMPORT_V1458_DATA')`.

Importer từ chối dữ liệu không mã hóa, khóa sai, pepper sai, thiếu tệp đính kèm, schema lạ và bảng đích đã có dữ liệu. Phiên đăng nhập cũ bị vô hiệu hóa; tài khoản phải xác thực lại. Người dùng dùng mã khôi phục hiện có hoặc được Bí thư cấp mã liên kết TOTP mới. Với Bí thư đầu tiên sau di trú, chủ dự án Apps Script có thể chạy `v1458CapMaXacThucDauTienChoBiThu(username, true)` sau khi trực tiếp xác minh danh tính.

API upload tệp đính kèm mới giới hạn 15 MiB/tệp và truyền theo chunk Base64 480.000 ký tự; mỗi tài khoản tối đa 5 phiên upload trong 15 phút. Mỗi chunk được mã hóa AES-GCM trước khi lưu Drive và được xác thực lại trước khi ghép. HTTP entry giới hạn 15 MiB cho toàn bộ một request, nhưng mỗi request upload chunk nhỏ hơn nhiều. Ảnh JPEG của yêu cầu cập nhật hồ sơ giữ Data URL đã kiểm tra tối đa 260.000 ký tự để tương thích màn hình duyệt cũ. Importer di trú chỉ nhận ZIP32 đã chuẩn hóa; giới hạn hiện tại là 18 MiB nén, 24 MiB giải nén, tối đa 2.000 mục và 16 MiB mỗi tệp. Trước khi tải ZIP lên Drive, chạy `tools/legacy-import-normalizer.html` trên máy tính. Công cụ dùng zip.js 2.25.1 để đọc ZIP64, ZIP có mật khẩu theo định dạng ZipCrypto/WinZip AES được thư viện hỗ trợ và ZIP nhiều phần kiểu `.z01… .zip` hoặc `.zip.001…`; nó kiểm tra đường dẫn, số mục, kích thước khai báo, CRC-32 và mã xác thực AES, rồi chỉ đóng gói lại đúng `server/data/store.json` (hoặc `data/store.json`) cùng `server/data/files/<32-hex-id>` (hoặc `data/files/<32-hex-id>`); tiền tố thư mục tùy ý bị từ chối. Mật khẩu ZIP được xử lý ngay trong trình duyệt, không gửi tới Apps Script/Drive; thư viện zip.js 2.25.1 được cài từ dependency có phiên bản ghim chính xác trong package-lock; GitHub Actions cài bằng `npm ci --ignore-scripts`, xác minh npm registry signatures/provenance bằng `npm audit signatures`, sau đó đóng gói asset cục bộ vào Pages và tạo SRI SHA-384 từ chính byte được build. Package-lock hiện có `integrity` cho 2/3 gói; bản `@zip.js/zip.js` chưa có trường SHA-512 integrity trong lockfile này, nên xác minh registry signature/provenance trong CI là điều kiện bắt buộc và phải có kết quả xanh trước production. Không tải thư viện ZIP từ CDN trong lúc nhập dữ liệu. Giới hạn an toàn: tổng ZIP nguồn 250 MiB, dữ liệu giải nén tối đa 24 MiB, 2.000 mục, một mục tối đa 16 MiB và ZIP chuẩn hóa tối đa 18 MiB. Vì Utilities.unzip materialize toàn bộ Blob của archive trước khi xử lý, mức 24 MiB là giới hạn bảo thủ chứ không phải bảo đảm chạy được trong mọi tài khoản. Apps Script kiểm tra thư mục trung tâm ZIP trước `Utilities.unzip`, kiểm tra dung lượng thực sau giải nén và rollback nếu ghi dữ liệu thất bại. Apps Script giới hạn mỗi lần chạy 6 phút; Importer bỏ tham chiếu Blob ZIP gốc sau unzip, chỉ giữ store Blob và các Blob tệp đính kèm, giải mã từng tệp một rồi bỏ tham chiếu plaintext. `Utilities.unzip()` vẫn tạo toàn bộ các Blob mục trong bộ nhớ; đây là giới hạn dung lượng bảo thủ, không phải streaming importer. Có ngân sách mềm 3,5 phút tính từ đầu bước đọc archive qua preflight, unzip, kiểm tra cấu trúc, xác minh mã hóa đến tạo tệp Drive; nếu vượt ngưỡng, hệ thống dừng trước khi commit Sheets và rollback tệp đã tạo. Vẫn không thể bảo đảm mọi archive trong ngưỡng byte đều chạy được; nếu gặp timeout ở bước unzip, hãy chia nhỏ nguồn trước khi chuẩn hóa. Chưa có thử nghiệm với tài khoản Google thật.

## Điều kiện bắt buộc trước production

- Backend workflow tự tạo `V1458_NOBLE_BUNDLE.gs`, xác minh payload và NIST self-test trong Apps Script thật đều PASS.
- `v1458CryptoGasSelfTest()` PASS trong Apps Script TEST project thật.
- `v1458DbSelfTest()` PASS trên bảng tính TEST riêng.
- Kiểm tra Drive folder ở chế độ riêng tư và tạo/đọc một backup thực tế.
- Test trình duyệt từ GitHub Pages gọi được Apps Script `/exec`, bao gồm redirect, đăng nhập mật khẩu + TOTP, tải ảnh/tệp và tải lại trang.
- Xem trước và đối chiếu đầy đủ dữ liệu cũ trước khi nhập vào database production.

Các API được rà soát là chỉ đọc (`status`, `publicBrand`, `getSalt`, `certPublic`, `assistantConfigStatus`, `ping`, `snapshot`, `attendanceSummary`, `sessionAttendance`, `backupList`, `fileGet`) dùng snapshot đọc không giữ ScriptLock ghi; snapshot kiểm tra marker và revision trước/sau, từ chối trả dữ liệu nếu có ghi đồng thời. Với API riêng tư, ScriptLock chỉ được giữ ngắn khi ghi nonce chống phát lại bền vững; API ghi giữ ScriptLock suốt giao dịch để tránh mất cập nhật. Nonce được lưu trong Script Properties, không dựa vào CacheService có thể evict; cửa sổ 3 phút, tối đa 128 nonce/phiên và 1.800 nonce toàn ứng dụng, dọn nonce hết hạn mỗi phút. Nếu vượt ngưỡng hoặc không ghi được thuộc tính thì API fail-closed. Đây làm tăng số lần truy cập PropertiesService; phải theo dõi quota theo loại tài khoản và số lượt gọi thực tế.

Không coi kiểm thử Node mock là kiểm thử Google Apps Script thật. Không chuyển traffic thật hoặc xóa máy chủ/dữ liệu Node cũ trước khi toàn bộ điều kiện trên được xác nhận.


## Phiên đăng nhập và HttpOnly

Token được giữ trong `sessionStorage` theo từng tab; tải lại cùng tab có thể tiếp tục sau khi máy chủ xác minh, còn đóng tab sẽ xóa phiên phía trình duyệt. Đây không phải cookie HttpOnly. `ContentService` của Apps Script trả về `TextOutput` và không có API đặt `Set-Cookie`/header tùy ý; do đó kiến trúc GitHub Pages gọi GAS trực tiếp không thể cấp cookie HttpOnly cho tài khoản ứng dụng. Biện pháp hiện tại là HTTPS, `credentials: omit`, HMAC theo nội dung/action, timestamp, nonce chống phát lại được lưu bền vững trong Script Properties và timeout phía máy chủ 30 phút. Muốn cookie HttpOnly thật phải bổ sung máy chủ/proxy HTTP cùng origin hoặc đổi kiến trúc hosting/xác thực.


## Giới hạn bảo mật và tải cần xác minh

- API đọc allow-list dùng cache snapshot AES-GCM ngắn hạn và không lấy khóa ghi chính; cache miss/eviction sẽ đọc lại toàn bộ Sheets. API ghi giữ ScriptLock toàn giao dịch. Không tuyên bố hệ thống đã loại bỏ tuần tự hóa ghi.
- Nonce chống phát lại được lưu trong Script Properties, tối đa 128 nonce cho một token trong 3 phút và 1.800 nonce trên toàn ứng dụng. Mỗi request riêng tư duyệt các thuộc tính hiện có; trước khi tăng số người dùng cần đo độ trễ và quota thực tế. Google hiện công bố quota Properties đọc/ghi 50.000/ngày (consumer), 500.000/ngày (Workspace), kho tối đa 500 KB và tối đa 9 KB mỗi giá trị: https://developers.google.com/apps-script/guides/services/quotas
- `Utilities.unzip()` materialize các Blob mục trong bộ nhớ, không phải ZIP stream. Importer chỉ hỗ trợ ZIP32 chuẩn hóa trong giới hạn 18 MiB nén, 24 MiB giải nén, 2.000 mục, một mục tối đa 16 MiB và ngân sách mềm 3,5 phút. Cần kiểm thử theo từng bản backup thực tế; archive lớn phải chuẩn hóa/chia nhỏ ở máy quản trị trước khi upload.
- Lockfile ghim đúng phiên bản và tarball URL; `@zip.js/zip.js@2.25.1` hiện chưa có SHA-512 `integrity` trong lockfile. CI yêu cầu `npm audit signatures` để kiểm tra chữ ký registry/provenance, còn Pages build tạo SRI SHA-384 từ byte vendor đã cài. Đây là lớp kiểm soát bổ sung, không phải lock hash hoàn chỉnh.
- Apps Script ContentService không phát được cookie `Set-Cookie; HttpOnly`; token vẫn dùng sessionStorage theo tab. HttpOnly thật yêu cầu HTTP backend/proxy cùng origin, không thể làm chỉ bằng Apps Script ContentService.

## T1458.038 safeguards and known limits

- Database cache revision corruption now rotates to a fresh timestamp namespace, preventing a stale CacheService entry under revision `1` from being reused.
- Only explicitly allow-listed read-only API actions use guarded snapshots outside the global database write lock. Mutating operations remain serialized because their existing business logic reads and updates a shared in-memory store.
- Import keeps only referenced attachment Blobs after store validation, moves the parsed object graph into the active store rather than cloning it, and aborts before the Sheets commit when its 3.5-minute safety budget is exhausted. It is still not streaming: `Utilities.unzip()` materializes entries, so the normalized ZIP32 limits remain 18 MiB compressed / 24 MiB expanded / 2,000 entries / 16 MiB per file.
- ZIP.js is vendored locally and served with build-generated SHA-384 SRI. Its npm package lock entry still lacks SHA-512 `integrity`; CI requires `npm audit signatures`, which mitigates but does not replace a lockfile hash.
- Do not claim HttpOnly: Apps Script ContentService cannot issue the required `Set-Cookie` response. Session token stays in `sessionStorage` per tab; a same-origin HTTP backend/proxy is required for true HttpOnly cookies.


## Deploy Readiness tự động

`GET /exec?action=health` là kiểm tra nhẹ dành cho truy cập thông thường. `GET /exec?action=deployReadiness` là probe triển khai: chỉ trả các cờ boolean, không trả Spreadsheet ID, số bản ghi, khóa hoặc bí mật. Probe kiểm tra bundle, chạy known-answer test AES-GCM NIST, xác thực định dạng data key, kiểm tra pepper và đọc header `V1458_STORE`. Backend workflow chỉ yêu cầu bundle + NIST test (để hỗ trợ giai đoạn bootstrap); Pages workflow yêu cầu toàn bộ điều kiện production.
