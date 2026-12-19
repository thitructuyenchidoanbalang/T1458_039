# Chi đoàn thôn Ba Lăng – V1458 (Google migration)

**Mục tiêu triển khai:** GitHub Pages + Google Apps Script + Google Sheets + Google Drive. Giao diện V1458 được giữ nguyên; chỉ lớp kết nối và phần xác thực bắt buộc cho môi trường Apps Script được thay đổi.

> **Phiên bản T1458.039 — DEPLOYMENT_GUARDED_SOURCE — CHƯA ĐƯỢC ĐƯA VÀO SỬ DỤNG THẬT.** Mã nguồn đã có API nghiệp vụ GAS, lưu trữ Sheets mã hóa, tệp đính kèm/backup Drive và xác thực mật khẩu + TOTP. Bundle AES-GCM Noble được workflow backend build tự động, đưa vào payload và push cùng các tệp `.gs`; Pages workflow kiểm tra readiness thật trước khi xuất bản. Vẫn phải chạy kiểm thử trực tiếp trên Apps Script/Sheets/Drive và trình duyệt thật. Kiểm thử mô phỏng cục bộ không thay thế các bước đó.

## Kiến trúc

| Thành phần | Vai trò |
|---|---|
| GitHub Pages | Phục vụ giao diện V1458, PWA, ảnh và biểu tượng. |
| Google Apps Script V8 | Xử lý 28 hành động API, xác thực, phân quyền, nhật ký và nghiệp vụ. |
| Google Sheets | Lưu 71 collection và 9 document logic trong bảng mã hóa `V1458_STORE`. Database có snapshot cache AES-GCM ngắn hạn; cache miss/eviction tự quay về Sheets. Các API chỉ đọc có snapshot revision-checked không giữ ScriptLock; mọi tác vụ ghi vẫn dùng ScriptLock toàn kho để tránh lost update. Khi nhiều người cùng ghi, khóa tuần tự vẫn là giới hạn thông lượng. |
| Google Drive | Lưu tệp đính kèm mã hóa và bản sao lưu riêng tư của bảng tính/tệp. |
| GitHub Actions | Kiểm tra mã, tạo bundle AES-GCM và triển khai Pages/GAS. Node.js chỉ dùng trong pipeline build/test, không làm máy chủ website. |

`reference/legacy-node/server.js` chỉ là **nguồn đối chiếu Node cũ** để regression-test API nghiệp vụ và định dạng dữ liệu; nó không được đưa lên GitHub Pages hoặc Apps Script.

## Các thay đổi tương thích đã thực hiện

- Giữ nguyên giao diện V1458; kiểm tra SHA-256 xác nhận 13 tài nguyên tĩnh không đổi. Các thay đổi được phép chỉ nằm ở hai đoạn bootstrap kết nối và nhãn xác thực cần thiết.
- Chuyển lớp API action-based và phân quyền sang `google/V1458_BUSINESS.gs`.
- Chuyển lưu trữ sang Sheets, mã hóa AES-256-GCM theo định dạng tương thích kho Node cũ.
- Chuyển tệp đính kèm sang Google Drive riêng tư: tối đa 15 MiB/tệp, truyền theo chunk Base64 480.000 ký tự; mỗi chunk được AES-GCM mã hóa và xác thực riêng trước khi ghép. Mỗi tài khoản được mở tối đa 5 phiên upload trong 15 phút. Tệp ảnh JPEG của yêu cầu cập nhật hồ sơ vẫn giữ Data URL đã kiểm tra (tối đa 260.000 ký tự) để màn hình duyệt hồ sơ cũ hoạt động đúng.
- Sao lưu đầy đủ là một cặp gồm bản sao Google Sheets và thư mục các tệp đính kèm. Phục hồi chỉ dành cho Bí thư, xác minh pepper, tất cả tham chiếu/tệp AES-GCM và quyền riêng tư từng tệp; tạo snapshot an toàn trước khi ghi, xóa các phiên cũ, và rollback khi ghi Sheets thất bại. Giữ 30 bản gần nhất.
- Thay Passkey/WebAuthn (không thể mang nguyên máy chủ Node vào GAS) bằng xác thực hai bước mật khẩu + TOTP. Mã TOTP có hạn, chống dùng lại và chống thử sai. Token phiên được giữ trong `sessionStorage`, nên tải lại cùng tab có thể tiếp tục sau khi máy chủ xác minh; đóng tab sẽ mất token. Đây **không phải** cookie `HttpOnly`; JavaScript vẫn đọc được token.
- API riêng tư dùng bearer token, HMAC gắn với action và toàn bộ nội dung JSON chuẩn hóa, timestamp và nonce chống phát lại. Nonce được ghi bền vững bằng Script Properties dưới khóa ngắn; có dọn mục hết hạn, giới hạn 128 yêu cầu/phiên trong cửa sổ 3 phút và từ chối khi kho đạt ngưỡng an toàn. Các API đọc chỉ khóa rất ngắn để ghi nonce rồi đọc snapshot không khóa; API ghi giữ ScriptLock toàn giao dịch. Apps Script không cung cấp Origin/IP như Node hoặc quyền đặt cookie/header tùy ý; không tuyên bố tương đương hoàn toàn với lớp HTTP cũ.
- Nhập ZIP cũ dùng `tools/legacy-import-normalizer.html` chạy cục bộ trong trình duyệt: hỗ trợ định dạng ZIP64, ZIP có mật khẩu theo kiểu ZipCrypto/WinZip AES và ZIP nhiều phần kiểu `.z01… .zip` / `.zip.001…`; kiểm CRC và authentication code, chỉ giữ đúng `server/data/store.json` (hoặc `data/store.json`) cùng các tệp đính kèm mã hóa ở đường dẫn được phép, từ chối mọi tiền tố thư mục tùy ý, rồi chuẩn hóa thành ZIP32. ZIP nguồn tối đa 250 MiB, dung lượng sau giải nén tối đa 24 MiB, tối đa 2.000 mục, mỗi tệp tối đa 16 MiB, ZIP kết quả tối đa 18 MiB. Apps Script importer kiểm tra metadata trước khi giải nén, kiểm tra dung lượng thực sau giải nén và rollback nếu nhập lỗi. Đây là các ngưỡng cứng; giới hạn thời gian 6 phút mỗi lần chạy Apps Script vẫn có thể khiến một ZIP lớn cần thu nhỏ hơn trước khi nhập.
- Cung cấp importer một lần cho bản backup mã hóa Node cũ. Không tự tạo khóa/pepper mới cho dữ liệu cũ.

## Sao lưu và phục hồi

Trong chế độ Google, trang Sao lưu & Phục hồi sử dụng bản sao đầy đủ trên Drive, không dùng JSON phía trình duyệt để khôi phục dữ liệu production. Sao lưu Drive không bao gồm Script Properties; `V1458_DATA_KEY` và `V1458_PEPPER` phải được lưu riêng trong kho bí mật ngoại tuyến đã mã hóa. Không phục hồi backup nếu pepper không khớp hoặc thiếu bất kỳ tệp nào. Không đưa khóa vào ZIP/GitHub.

## Trợ lý thanh niên (Trợ lý Ba Lăng)

Trợ lý giữ phần tra cứu dữ liệu nội bộ theo quyền đang đăng nhập. Với câu hỏi ngoài dữ liệu Chi đoàn, trình duyệt gửi câu hỏi tới Apps Script; Apps Script gọi Gemini qua Interactions API bằng API key trong Script Properties `V1458_GEMINI_API_KEY`. Chỉ BCH được cấu hình khóa qua nút ⚙ trong khung Trợ lý. Giới hạn hiện tại là 8 câu hỏi/tài khoản/60 giây và tối đa 1.500 ký tự mỗi câu hỏi. Mọi request Gemini đặt `store:false`; chỉ câu hỏi hiện tại được gửi, không gửi lịch sử chat hay hồ sơ người dùng. Lịch sử chat hiển thị trong `sessionStorage` được tách theo tài khoản; câu hỏi AI được xử lý độc lập, nên khi hỏi tiếp cần nhắc lại ngữ cảnh.

Bản cũ từng lưu Gemini API Key trong trình duyệt. Khóa cũ không tự động truyền lên máy chủ; BCH cần nhập khóa vào khung ⚙. Sau khi lưu khóa mới thành công, bản khóa cũ trên trình duyệt mới được xóa. Google Search grounding phụ thuộc model, quota và điều kiện dịch vụ hiện hành của Google. Nếu Search bị từ chối, Trợ lý thử lại một lần bằng Gemini thường và ghi rõ câu trả lời không có xác minh web; nếu Gemini cũng hết quota thì báo lỗi. Khi AI chưa cấu hình/lỗi, Trợ lý không tự gửi câu hỏi sang Wikipedia; chỉ hiện liên kết để người dùng chủ động mở.

## Kiểm tra cục bộ

Cần Node.js 22 trở lên để chạy bộ kiểm tra nguồn (không phải để hosting):

```bash
npm test
npm run check
```

Các bài kiểm tra cục bộ dùng mock cho Google services. Bundle Noble thật được build và kiểm tra trong GitHub Actions; workflow backend xác minh bundle được push vào Apps Script và chạy NIST self-test tại endpoint `deployReadiness`. Chưa có xác nhận workflow đã chạy trên repository và tài khoản Google thực tế của bạn.

## Cấu hình triển khai

Đọc **[GOOGLE_GITHUB_DEPLOYMENT.md](GOOGLE_GITHUB_DEPLOYMENT.md)** để thiết lập project Google riêng, Script Properties, GitHub Actions variables/secrets, Pages và Web App. Lần đầu chạy backend workflow sẽ tự build/push bundle AES-GCM và tạo Web App deployment; artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` cung cấp ID/URL để lưu vào GitHub Variables. Các lần sau tự cập nhật đúng deployment cũ. Không phải thêm `V1458_NOBLE_BUNDLE.gs` thủ công. Không dùng Apps Script project của V143 hoặc project đang phục vụ hệ thống khác.

## An toàn dữ liệu

- Không đưa khóa `V1458_DATA_KEY`, pepper, mã thiết lập, `.clasprc.json`, `.clasp.json`, `store.json` hay `server/data/` lên GitHub.
- Bản backup Drive không sao lưu Script Properties. Quản trị viên phải lưu riêng `V1458_DATA_KEY` và `V1458_PEPPER` trong kho bí mật ngoại tuyến đã mã hóa; nếu mất các giá trị này, dữ liệu backup mã hóa không thể giải mã.
- Không bật website công khai trước khi test crypto thật, Sheets/Drive thật và đăng nhập TOTP trên trình duyệt.
- Không xóa máy chủ hoặc bản backup cũ sau khi chuyển dữ liệu. Chỉ ngừng hệ thống cũ khi đã đối chiếu số lượng dữ liệu/tệp và thử khôi phục thành công.
- Nếu kho Node hiện đang chứa dữ liệu thật, cần lấy bản backup mới nhất từ máy chủ đang vận hành; ZIP mã nguồn thường không có `server/data/`.

## Công cụ di trú ZIP một lần

Sau khi xuất bản GitHub Pages, mở `https://<địa-chỉ-GitHub-Pages>/tools/legacy-import-normalizer.html` trên máy tính, chọn một ZIP hoặc toàn bộ các phần ZIP nhiều tập, nhập mật khẩu ZIP nếu có và nhấn **Kiểm tra và chuẩn hóa ZIP**. Tải ZIP kết quả xuống, tải lên Google Drive ở chế độ Riêng tư, sau đó mới chạy hàm xem trước trong Apps Script. Mật khẩu ZIP chỉ được xử lý trên thiết bị. Công cụ sử dụng zip.js 2.25.1 đóng gói cục bộ, có SRI SHA-384 tạo tại build và xác minh chữ ký/provenance npm trong pipeline; hỗ trợ ZIP64/mật khẩu/split theo chuẩn thư viện đã ghim, nhưng đầu ra vẫn phải nằm trong ngưỡng 18 MiB nén và 24 MiB giải nén để GAS xử lý.

## Tài liệu

- `GOOGLE_GITHUB_DEPLOYMENT.md` – hướng dẫn cấu hình và điều kiện cutover.
- `README_BUILD_AES_GCM_GITHUB.md` – build và tự động đưa bundle AES-GCM vào Apps Script.
- `docs/T1458.039.md` – phiên đăng nhập, giới hạn nền tảng và công cụ chuẩn hóa ZIP.
- `AUDIT_T1458.039.md` – kết quả rà soát tệp, lỗi đã sửa và rủi ro còn lại.
- `TEST_T1458.039.md` – kết quả kiểm thử và các điều kiện chưa xác nhận.


## Giới hạn vận hành cần kiểm thử trước production

- Các API đọc đã được allow-list có thể dùng snapshot Sheets mã hóa trong CacheService và tránh khóa ghi chính; cache chỉ là tăng tốc, cache miss/eviction vẫn đọc lại toàn bộ kho từ Sheets. Mọi thao tác ghi vẫn tuần tự hóa bằng ScriptLock để không mất cập nhật.
- Chống phát lại HMAC dùng nonce bền vững trong Script Properties (tối đa 128 nonce/phiên trong 3 phút, tối đa 1.800 nonce toàn ứng dụng). Mỗi yêu cầu riêng tư phải đọc kho thuộc tính để kiểm tra replay; cần đo quota/thời gian dưới tải. Quota tham khảo hiện hành: 50.000 thao tác đọc/ghi mỗi ngày với tài khoản consumer, 500.000 với Google Workspace; tổng Script Properties 500 KB và tối đa 9 KB/giá trị. Các giới hạn do Google công bố có thể thay đổi: https://developers.google.com/apps-script/guides/services/quotas
- `Utilities.unzip()` của Apps Script tạo Blob cho các mục archive; không có xử lý ZIP streaming trong importer hiện tại. Ngưỡng 18 MiB nén/24 MiB giải nén/2.000 mục/16 MiB mỗi tệp là chốt chặn bảo thủ, không phải bảo đảm mọi archive vừa ngưỡng sẽ chạy xong.
- `tools/gas-crypto-build/package-lock.json` ghim phiên bản và URL tarball; riêng `@zip.js/zip.js@2.25.1` chưa có trường SHA-512 `integrity` trong lockfile. GitHub Actions bắt buộc `npm audit signatures` để xác minh registry signature/provenance theo npm, đồng thời build Pages tạo SRI SHA-384 từ asset cục bộ thực tế. Không xem chữ ký registry là thay thế hoàn toàn cho `integrity` trong lockfile.
- Cookie HttpOnly thật không thể được phát từ Apps Script ContentService; token vẫn nằm trong sessionStorage theo tab. Muốn HttpOnly phải có HTTP backend/proxy cùng origin ngoài kiến trúc GitHub Pages → Apps Script hiện tại.

## T1458.038 – Additional migration and database safeguards

- A damaged/missing database cache revision now rotates to a fresh timestamp namespace; it never resets to the reusable revision `1`.
- Legacy import drops orphan attachment Blob references after validating the store, transfers the validated object graph into the database without a second full JSON clone, and re-checks the 3.5-minute safety budget immediately before Sheets commit.
- The importer remains bounded, not streaming: Apps Script `Utilities.unzip()` materializes the archive entries, and the importer processes one normalized ZIP32 at a time (18 MiB compressed, 24 MiB expanded, 2,000 entries, 16 MiB per entry).
- `@zip.js/zip.js@2.25.1` remains pinned to an exact version, but its `package-lock.json` entry lacks an SHA-512 `integrity` field. GitHub Actions requires `npm audit signatures`; this is mitigation, not full hash pinning.
- True HttpOnly cookies remain impossible in the GitHub Pages → Apps Script ContentService architecture. Session tokens remain in per-tab `sessionStorage`, protected by action/body HMAC and replay prevention; use of an HTTP backend/proxy would be required for HttpOnly.
