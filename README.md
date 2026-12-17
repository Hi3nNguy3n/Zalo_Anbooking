# Đọc nhóm Zalo → Claude phân tích → Google Sheet

Chỉ đọc: không gửi tin, không gửi "đã xem", không thả cảm xúc.

## Chạy

Cần Node.js 18+ và Claude CLI đã đăng nhập (`claude`).

```bash
cd zalo_bridge
npm install
npm start          # mở http://127.0.0.1:3900
```

1. Bấm **Tạo mã QR**, quét bằng app Zalo trên điện thoại.
2. Tick các nhóm cần theo dõi. Chỉ tin của nhóm được tick mới được lưu.
3. Vào **Cài đặt** chỉnh yêu cầu trích xuất và các cột.
4. Bấm **Phân tích & lưu Sheet**, hoặc đặt số phút để tự chạy.

## Nối Google Sheet (làm một lần)

1. Mở Google Sheet, chọn Tiện ích mở rộng → Apps Script, dán nội dung `apps_script.gs`.
2. Đổi `TOKEN` thành một chuỗi bí mật dài.
3. Triển khai → Tùy chọn triển khai mới → Ứng dụng web. Thực thi: **Tôi**. Truy cập: **Bất kỳ ai**.
4. Dán URL `/exec` và chuỗi bí mật vào tab **Cài đặt**.

Chưa nối Sheet thì dữ liệu vẫn được lưu trong máy, xem ở tab **Dữ liệu** hoặc tải CSV.

## Bảng giá từ sheet ghim

Tab **Bảng giá ghim** đọc mọi link Google Sheet công khai trong tin ghim của các nhóm được tick, rồi cho Claude trích thành bảng (CSV, hoặc tab `SanPham` trong Google Sheet của bạn). Sheet lớn chạy lâu và tốn hạn mức Claude; dừng rồi chạy lại sẽ làm tiếp từ chỗ dở. Nếu đã triển khai Apps Script bản cũ, dán lại `apps_script.gs` và triển khai phiên bản mới.

## Dữ liệu phòng

Tab **Dữ liệu phòng** gộp quỹ phòng/giá phòng Claude trích từ tin nhắn (bấm **Cập nhật từ tin nhắn**) với các dòng khách sạn, du thuyền, combo từ sheet ghim. Lọc được, tải CSV, hoặc ghi vào tab `Phong`.

## So sánh giá giữa đối tác

Tab **So sánh giá**: lấy khách sạn trong quỹ phòng của một nhóm, tìm trong file giá ghim của nhóm kia, so cùng hạng phòng và ngày. **Tải Excel tổng hợp** có bảng chọn đối tác và chi tiết sản phẩm từng bên. Dòng "cần kiểm tra" phải đối chiếu lại trước khi đặt.

## Lưu ý

- `zca-js` là thư viện không chính thức. Zalo có thể hạn chế hoặc khóa tài khoản.
- Mỗi tài khoản chỉ có một phiên web. Mở Zalo Web nơi khác sẽ làm app mất kết nối.
- App chỉ tự nhận tin khi đang chạy. Tin cũ: bấm **Đồng bộ từ điện thoại** rồi xác nhận trên điện thoại. Zalo gửi về mọi hội thoại, app chỉ lưu các nhóm được tick.
- Tin ghim và ghi chú: tick nhóm, hoặc bấm **Tải tin cũ & tin ghim**.
- Tin nhắn của nhóm được gửi tới Claude để phân tích.
- Thay đổi hoặc hủy đặt chỗ được ghi thành dòng mới, không sửa dòng cũ.
- `zalo_bridge/zalo_session.json` và `data/` chứa phiên đăng nhập và nội dung chat. Không commit, không chia sẻ.
- `zalo_bridge/bot.js`, `login_qr.js` và `zalo_server.py` là file gốc của kit (`README_KIT.md`). `bot.js` + `zalo_server.py` **tự trả lời tin nhắn**, đừng chạy nếu chỉ muốn đọc.

## Test

```bash
cd zalo_bridge && npm test
```
