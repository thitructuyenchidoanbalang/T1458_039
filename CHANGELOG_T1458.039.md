# CHANGELOG T1458.039

- Sửa backend workflow để lần đầu tự tạo versioned Web App deployment khi chưa có ID/URL; không yêu cầu tạo deployment bằng tay trước.
- Khi đã có deployment ID, workflow cập nhật đúng deployment hiện tại; nếu chỉ có URL hợp lệ thì suy ra ID, đồng thời dừng nếu ID/URL không khớp.
- Thêm `tools/parse-clasp-deployment.mjs` để xác định deployment ID từ output/list của clasp và fail-closed nếu dữ liệu mâu thuẫn.
- Thêm kiểm thử parser gồm URL hợp lệ, fallback từ danh sách deployment, deployment không tìm thấy và trường hợp ID/URL xung đột.
- Thêm artifact `V1458-APPS-SCRIPT-DEPLOYMENT-INFO` để quản trị viên lưu ID và URL vào GitHub Variables sau lần deploy đầu tiên.
- Chuyển artifact upload lên trước bước readiness probe để vẫn lấy được deployment ID/URL nếu probe thất bại do OAuth/setup.
- Cập nhật README và hướng dẫn triển khai để mô tả đúng quy trình không cần thêm `V1458_NOBLE_BUNDLE.gs` hoặc tạo Web App thủ công.
