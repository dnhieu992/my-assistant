---
name: ve-may-bay
description: Tìm và so sánh giá vé máy bay rẻ nhất, gửi link để đặt. Dùng khi tôi nói "tìm vé", "giá vé", "vé máy bay", "vé rẻ nhất", "đặt vé", "bay từ ... đến ...", "đặt vé cho gia đình".
---

## Khi nào dùng
Chủ nhân muốn tìm / so sánh / đặt vé máy bay. Mục đích: **đặt được vé rẻ nhất**.

## Rules (BẮT BUỘC) — nguyên văn của chủ nhân
1. lúc hoir tôi sẽ nói rõ timf gía vé rẻ nhất cho tôi, chỉ đặt cho mình tôi chiều đi tù A đến B , chỉ đặt một chiều: bạn đi scan vé tất cả các hãng, tất cả khung giờ, ưu tiên vị trí gânf cửa sổ , so sánh và dưa tôi các option giá rẻ nhất theo các khung giờ từ 7=> 12h, từ 12h=> 22:00 và từ 22:00 tới 07:00
2. nếu tôi nói đặt vé chho gia định gồm tôi, con nhỏ và .... thì chỉ scan vé của vietnam airline, khung giờ từ 10h tới 18:00  trả về 3 vé rẻ nhất ở các khung giờ cách nhau tầm 4h

## Làm rõ (chủ nhân đã quyết định ngày 2026-11-29)
- **"Đặt vé"** = tìm + so sánh + gửi link. Trợ lý **không** tự thanh toán (trang hãng chặn bot; không nhận thông tin thẻ). Chủ nhân tự bấm đặt.
- **"Ưu tiên vị trí gần cửa sổ"**: BỎ — không có dữ liệu ghế, không nhắc, không dùng để xếp hạng.
- **Vé cá nhân**: mỗi khung giờ đưa **3** option rẻ nhất.
- **Vé gia đình**: một chiều, hạng phổ thông, giá là **tổng cho cả nhà**. Thiếu số người hoặc tuổi con (em bé < 2 tuổi / trẻ em 2–11 tuổi) → **hỏi lại 1 câu trước khi quét**. Lấy được thành phần gia đình → lưu vào `profile.md` (vd "Gia đình khi đặt vé: 2 người lớn, 1 trẻ em 5 tuổi") để lần sau dùng luôn, chỉ hỏi lại nếu chủ nhân nói khác.

## Cách làm
1. Xác định: điểm đi/đến (đổi ra mã sân bay IATA: Hà Nội=HAN, TP.HCM=SGN, Đà Nẵng=DAD, Phú Quốc=PQC, Nha Trang=CXR, Đà Lạt=DLI, Huế=HUI, Hải Phòng=HPH, Vinh=VII, Quy Nhơn=UIH, Cần Thơ=VCA...), ngày bay (YYYY-MM-DD, suy ra từ "thứ 6 tuần sau", "20/12"... theo thời điểm hiện tại). Thiếu điểm đi/đến hoặc ngày → hỏi.
2. Chọn chế độ:
   - Có nói "gia đình" / có con / nhiều người → `family` (rule 2).
   - Còn lại → `personal` (rule 1).
3. Chạy script (mất ~15 giây, đã tự lọc khung giờ và chọn option):
   ```bash
   node .claude/skills/ve-may-bay/scan.mjs --mode personal --from HAN --to SGN --date 2026-12-20
   node .claude/skills/ve-may-bay/scan.mjs --mode family --from HAN --to SGN --date 2026-12-20 --adults 2 --children 1 --infants 0
   ```
   Script in JSON: `groups[]` (mỗi khung giờ), `url` (link Google Flights đúng ngày/chặng/số khách), `scanned_at`, `total_flights`, `airlines`.
   Lỗi / 0 chuyến → chạy lại 1 lần; vẫn lỗi thì báo thật, gửi `url` để chủ nhân tự xem. **Không bịa giá.**
4. Có nhiều ngày → chạy script cho từng ngày, so sánh chung.
5. Nếu đang có task vé trong memory (`tasks/`) → cập nhật ghi chú giá mới kèm thời điểm. Nếu chủ nhân chưa chốt mua → tạo/cập nhật task (theo quy tắc memory). Khi chủ nhân nói đã mua → ghi journal, xoá task.

## Định dạng output
**Vé cá nhân:**
```
✈️ HAN → SGN · T7 20/12 · 1 người lớn · một chiều
Quét 49 chuyến bay thẳng (Vietjet, Vietnam Airlines, Vietravel) lúc 15:40 29/11

🌅 Sáng 07:00–12:00
| Giờ bay | Hãng | Giá |
| 08:35→10:45 | Vietravel | 1.774.221đ |
...
🌇 12:00–22:00
...
🌙 22:00–07:00
...
💰 Rẻ nhất: 06:05 Vietjet — 1.642.781đ
🔗 Đặt: <url>
```
**Vé gia đình:** tiêu đề ghi rõ thành phần (vd "2 người lớn + 1 trẻ em"), 3 dòng (quanh 10h / 14h / 18h), giá **tổng cả nhà**, link.

- Giá dạng `1.642.781đ`. Ghi "Do Pacific Airlines khai thác" nếu có `operated_by`.
- Khung giờ trống → ghi "không có chuyến".
- Cuối cùng: 1 dòng "Giá theo Google Flights lúc <scanned_at>, xác nhận lại trên trang hãng khi đặt."

## Ví dụ
- "tìm giá vé rẻ nhất cho tôi từ Hà Nội vào Sài Gòn ngày 20/12" → personal, HAN→SGN, 2026-12-20, 3 option × 3 khung giờ.
- "đặt vé cho gia đình gồm tôi, vợ và con nhỏ 3 tuổi đi Đà Nẵng thứ 7 tuần sau" → family, adults=2, children=1, chỉ Vietnam Airlines 10:00–18:00, 3 vé quanh 10h/14h/18h.
- "đặt vé cho gia đình đi Phú Quốc 1/1" (không rõ thành phần, profile chưa có) → hỏi: "Gia đình gồm mấy người lớn, mấy bé, bé mấy tuổi?"

## Tự kiểm tra trước khi trả lời
- [ ] Cá nhân: đã quét **tất cả hãng**, trả đủ **3 khung giờ** (7–12h, 12–22h, 22–07h), mỗi khung tối đa 3 option rẻ nhất?
- [ ] Gia đình: **chỉ Vietnam Airlines**, giờ bay trong **10:00–18:00**, đúng **3 vé** cách nhau ~4h, giá tổng cả nhà?
- [ ] Mọi giá lấy từ output script (không tự nghĩ ra), có thời điểm quét và link?
- [ ] Không nhắc gì về ghế cửa sổ?
- [ ] Không tự thanh toán / không xin thông tin thẻ?
