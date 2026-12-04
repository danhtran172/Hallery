# Hallery Clipper

Tiện ích Chrome/Edge/Cốc Cốc: lưu trang đang xem thành **một item mới** trong một gallery của Hallery — giống "Save to Notion", nhưng ghi qua Hallery (gallery Notion lẫn gallery lưu trên Hallery).

## Cài (chế độ nhà phát triển)

1. Mở `chrome://extensions` (Edge: `edge://extensions`), bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `extension/` này.
3. Ghim icon Hallery lên thanh công cụ.
4. Đăng nhập Hallery trong một tab của **cùng trình duyệt** — tiện ích dùng chung phiên đăng nhập đó, không cần token.
5. Hallery không chạy ở `http://localhost:3000`? Bấm ⚙ trong panel để đổi địa chỉ (LAN, Vercel…).

Sửa code xong: bấm ⟳ (Reload) ở thẻ tiện ích trong `chrome://extensions`, rồi tải lại trang đang thử.

## Dùng

- Bấm icon, hoặc **Alt+Shift+S** → side panel mở bên phải, đã điền sẵn.
- Chọn gallery ở trên cùng. Hallery nhớ gallery theo từng trang web (lưu từ store.steampowered.com lần sau tự chọn Game Station).
- **Điền thông minh**: tiêu đề, link, mô tả, tác giả/nhà phát triển, ngày phát hành, tag/thể loại, giá, điểm, thời lượng… lấy từ og/meta, JSON-LD (Product, Book, Movie, VideoGame, Article…), thẻ tag của trang, và công thức riêng cho Steam, YouTube. Property được khớp theo **tên** (Việt/Anh, không dấu cũng được) rồi theo **kiểu**. Mỗi ô điền sẵn có nhãn nhỏ cho biết lấy từ đâu.
  - Select / multi-select chỉ chọn lựa chọn **đã có**; tag lạ hiện thành gợi ý "+ tag" để bấm thêm. Multi-select chưa có lựa chọn nào thì lấy luôn tag của trang.
  - Mặc định của form "+ Thêm item" (cố định / hôm nay / như lần trước) điền những ô trang không có.
- **🎯 bên cạnh mỗi ô**: bấm rồi chỉ vào một phần trên trang (`↑` chọn khung lớn hơn, `Esc` huỷ). Lựa chọn được **nhớ cho trang web + gallery đó** và tự lấy lại lần sau.
- **Ảnh**: mỗi chỗ đặt ảnh của gallery là một ô — ảnh bìa page, property Files, link ảnh (nếu gallery lấy cover từ URL), "Ảnh preview" của Hallery. Chọn ô, rồi:
  - bấm ảnh trong lưới "Ảnh trên trang";
  - **Chọn trên trang**: bấm lần lượt nhiều ảnh trên trang;
  - **Chụp vùng**: kéo một hình chữ nhật để chụp màn hình phần đó;
  - kéo thả ảnh từ trang / từ máy, hoặc dán `Ctrl+V`;
  - chuột phải ảnh trên trang → "Thêm ảnh này vào Hallery".
- Chuột phải đoạn chữ đang chọn → đưa vào ô Ghi chú/Mô tả.
- Trang đã lưu rồi (trùng link trong một property URL) → panel báo kèm nút mở item cũ.
- **Ctrl+Enter** để lưu.

## Ảnh đi đâu

Ảnh được tải về rồi gửi lên Hallery **từng ảnh một** (thu nhỏ ≤ 2560 px, ≤ 3,5 MB): gallery Notion → upload vào Notion; gallery lưu trên Hallery / Ảnh preview → Supabase Storage (WebP Full HD). Ảnh tiện ích không đọc được (chặn hotlink) thì server Hallery tải hộ, kèm Referer của trang. Property kiểu URL chỉ nhận link ảnh gốc.

## Giới hạn

- Chỉ Chromium ≥ 116 (side panel). Firefox chưa hỗ trợ.
- Không đọc được trang hệ thống (`chrome://`, Web Store) — vẫn điền tay được.
- Chụp vùng chỉ chụp phần đang hiện trên màn hình.
- Upload lên Notion phải được gắn vào page trong 1 giờ — panel làm liền một mạch nên không chạm giới hạn này.
