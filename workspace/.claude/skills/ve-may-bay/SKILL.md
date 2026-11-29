---
name: ve-may-bay
description: Tìm và so sánh giá vé máy bay rẻ nhất (một ngày hoặc cả khoảng ngày), đánh dấu giá khuyến mãi, gửi link để đặt. Dùng khi tôi nói "tìm vé", "giá vé", "vé máy bay", "vé rẻ nhất", "đặt vé", "bay từ ... đến ...", "từ ngày ... đến ngày ...", "đặt vé cho gia đình", "khuyến mãi vé".
---

## Khi nào dùng
Chủ nhân muốn tìm / so sánh / đặt vé máy bay. Mục đích: **đặt được vé rẻ nhất**.

## Rules (BẮT BUỘC) — nguyên văn của chủ nhân
1. lúc hoir tôi sẽ nói rõ timf gía vé rẻ nhất cho tôi, chỉ đặt cho mình tôi chiều đi tù A đến B , chỉ đặt một chiều: bạn đi scan vé tất cả các hãng, tất cả khung giờ, ưu tiên vị trí gânf cửa sổ , so sánh và dưa tôi các option giá rẻ nhất theo các khung giờ từ 7=> 12h, từ 12h=> 22:00 và từ 22:00 tới 07:00
2. nếu tôi nói đặt vé chho gia định gồm tôi, con nhỏ và .... thì chỉ scan vé của vietnam airline, khung giờ từ 10h tới 18:00  trả về 3 vé rẻ nhất ở các khung giờ cách nhau tầm 4h
3. thông hường tôi sẽ không nói rõ ngày mua vé cụ thể mà chỉ scan từ ngày đến ngày thôi, nên phải trả về theo cả ngày nữa. và có cách nào scan được khuyến mãi không

## Làm rõ (chủ nhân đã quyết định ngày 2026-11-29)
- **"Đặt vé"** = tìm + so sánh + gửi link. Trợ lý **không** tự thanh toán (trang hãng chặn bot; không nhận thông tin thẻ). Chủ nhân tự bấm đặt.
- **"Ưu tiên vị trí gần cửa sổ"**: BỎ — không có dữ liệu ghế, không nhắc, không dùng để xếp hạng.
- **Vé cá nhân**: mỗi khung giờ đưa **3** option rẻ nhất.
- **Vé gia đình**: một chiều, hạng phổ thông, giá là **tổng cho cả nhà**. Thiếu số người hoặc tuổi con (em bé < 2 tuổi / trẻ em 2–11 tuổi) → **hỏi lại 1 câu trước khi quét**. Lấy được thành phần gia đình → lưu vào `profile.md` (vd "Gia đình khi đặt vé: 2 người lớn, 1 trẻ em 5 tuổi") để lần sau dùng luôn, chỉ hỏi lại nếu chủ nhân nói khác.
- **Khoảng ngày** (rule 3): tối đa **31 ngày** mỗi lần quét; dài hơn → đề nghị chia nhỏ.
  - Cá nhân: **bảng theo ngày** (mỗi ngày 1 dòng, giá rẻ nhất của từng khung giờ, đánh dấu ngày rẻ nhất) **+ top 3 rẻ nhất toàn kỳ cho từng khung giờ** (ghi rõ ngày).
  - Gia đình: **bảng theo ngày** (3 cột giá quanh 10h / 14h / 18h) **+ 3 ngày rẻ nhất** chi tiết đủ 3 vé có giờ bay.
- **Khuyến mãi** (rule 3) — làm cả hai:
  - 🔥 Đánh dấu vé **rẻ bất thường** (script gắn `promo_suspect` khi rẻ hơn ≥ 25% so với giá trung vị của các chuyến đã quét) — ghi "có thể là giá khuyến mãi, −X% so với mặt bằng".
  - 🔎 Tìm trên web **chương trình khuyến mãi đang chạy** của các hãng liên quan chặng/ngày bay (Vietjet, Vietnam Airlines, Bamboo, Vietravel): tên CTKM, điều kiện, thời gian mở bán / thời gian bay, nguồn. Chỉ lấy CTKM **còn hiệu lực** tại thời điểm hiện tại; không chắc còn hiệu lực → ghi rõ "chưa xác nhận".
  - Nói thật giới hạn khi được hỏi: không thấy được mã giảm giá trong app, ưu đãi thẻ/ví, giá hội viên.

## Cách làm
1. Xác định: điểm đi/đến (mã IATA: Hà Nội=HAN, TP.HCM=SGN, Đà Nẵng=DAD, Phú Quốc=PQC, Nha Trang=CXR, Đà Lạt=DLI, Huế=HUI, Hải Phòng=HPH, Vinh=VII, Quy Nhơn=UIH, Cần Thơ=VCA...), **một ngày hoặc khoảng ngày** (YYYY-MM-DD, suy ra từ "tuần sau", "từ 18 đến 24/12", "cuối tháng 12"... theo thời điểm hiện tại). Thiếu điểm đi/đến hoặc ngày → hỏi.
2. Chọn chế độ: có "gia đình" / có con / nhiều người → `family` (rule 2); còn lại → `personal` (rule 1).
3. Chạy script — **đặt `timeout: 600000` cho Bash tool** (quét khoảng 6–8 giây/ngày, 2 tab song song; 31 ngày ≈ 3–4 phút; script tự dừng sau 7 phút):
   ```bash
   node .claude/skills/ve-may-bay/scan.mjs --mode personal --from HAN --to SGN --date 2026-12-20
   node .claude/skills/ve-may-bay/scan.mjs --mode personal --from HAN --to SGN --date-from 2026-12-18 --date-to 2026-12-24
   node .claude/skills/ve-may-bay/scan.mjs --mode family --from HAN --to SGN --date-from 2026-12-18 --date-to 2026-12-24 --adults 2 --children 1 --infants 0
   ```
   **Trong lúc script chạy**, song song tìm CTKM trên web (WebSearch) — không chờ script xong.
4. Đọc JSON:
   - `groups[]`: top option theo khung giờ (toàn kỳ). `daily[]`: theo ngày. `cheapest_day` / `top3_days`.
   - `failed_dates` có ngày → chạy lại **một lần** chỉ các ngày đó: `--dates 2026-12-21,2026-12-24` (giữ nguyên các tham số khác), rồi gộp kết quả. Vẫn lỗi → ghi rõ "chưa quét được: <ngày>" kèm link `urls_by_date[<ngày>]`.
   - `skipped_dates` (hết thời gian) → báo và đề nghị quét tiếp phần còn lại.
   - `blocked_by_google` có giá trị → báo Google đang tạm chặn, đề nghị thử lại sau 15–30 phút. **Không bịa giá.**
5. Cập nhật memory: chưa chốt mua → tạo/cập nhật task (ghi giá rẻ nhất kèm thời điểm quét). Chủ nhân nói đã mua → ghi journal, xoá task.

## Định dạng output
**Một ngày — cá nhân:**
```
✈️ HAN → SGN · CN 20/12 · 1 người lớn · một chiều
Quét 49 chuyến bay thẳng (Vietjet, Vietnam Airlines, Vietravel) lúc 15:40 29/11

🌅 Sáng 07:00–12:00
| Giờ bay | Hãng | Giá |
| 08:35→10:45 | Vietravel | 1.774.221đ |
...
🌇 12:00–22:00 ...
🌙 22:00–07:00 ...
💰 Rẻ nhất: 06:05 Vietjet — 1.642.781đ
🔗 Đặt: <url>
```
**Khoảng ngày — cá nhân:**
```
✈️ SGN → HAN · 26/12 → 08/01 (14 ngày) · 1 người lớn
Quét 694 chuyến lúc ...

📅 Theo ngày (giá rẻ nhất mỗi khung)
| Ngày | Sáng | Chiều | Đêm |
| T6 26/12 | 1.77tr | 1.64tr | 1.64tr |
| T3 30/12 ⭐ | 1.62tr | 1.43tr🔥 | 1.64tr |
...
🏆 Top 3 toàn kỳ — Sáng 07–12h
| Ngày | Giờ | Hãng | Giá |
...
(tương tự cho 12–22h và 22–07h)

🔥 Giá khuyến mãi nghi vấn: 30/12 18:10 Vietjet 1.426.781đ (−35% so với mặt bằng)
🎁 CTKM đang chạy: • <tên> — <điều kiện, hạn> (nguồn)
🔗 Link theo ngày: 30/12 <url> · ...
```
**Khoảng ngày — gia đình:** bảng `| Ngày | ~10h | ~14h | ~18h |` (giá tổng cả nhà, rút gọn "6.14tr"), rồi "🏆 3 ngày rẻ nhất" — mỗi ngày đủ 3 vé có giờ bay + giá đầy đủ + link ngày đó.

- Trong bảng theo ngày được rút gọn giá ("1.64tr"); trong top/chi tiết ghi đủ `1.642.781đ`.
- Ngày rẻ nhất đánh ⭐, vé nghi khuyến mãi đánh 🔥. Ghi "Do Pacific Airlines khai thác" nếu có `operated_by`. Khung giờ trống → "–".
- Cuối cùng: 1 dòng "Giá theo Google Flights lúc <scanned_at>, xác nhận lại trên trang hãng khi đặt."

## Ví dụ
- "tìm giá vé rẻ nhất cho tôi từ Hà Nội vào Sài Gòn ngày 20/12" → personal, 1 ngày.
- "tìm vé rẻ nhất cho tôi Sài Gòn ra Hà Nội từ 26/12 đến 8/1" → personal, 14 ngày: bảng theo ngày + top 3 mỗi khung + 🔥 + CTKM.
- "đặt vé cho gia đình gồm tôi, vợ và con nhỏ 3 tuổi đi Đà Nẵng tuần sau" → family, adults=2, children=1, khoảng 7 ngày của tuần sau, chỉ Vietnam Airlines 10:00–18:00.
- "đặt vé cho gia đình đi Phú Quốc dịp 1/1" (không rõ thành phần, profile chưa có) → hỏi: "Gia đình gồm mấy người lớn, mấy bé, bé mấy tuổi? Bay khoảng ngày nào?"

## Tự kiểm tra trước khi trả lời
- [ ] Cá nhân: đã quét **tất cả hãng**, đủ **3 khung giờ** (7–12h, 12–22h, 22–07h), mỗi khung tối đa 3 option rẻ nhất?
- [ ] Gia đình: **chỉ Vietnam Airlines**, giờ bay **10:00–18:00**, **3 vé** cách nhau ~4h mỗi ngày, giá tổng cả nhà?
- [ ] Khoảng ngày: có **bảng theo ngày** + phần top (cá nhân: top 3 mỗi khung; gia đình: 3 ngày rẻ nhất)?
- [ ] Đã đánh dấu 🔥 các vé `promo_suspect` và có mục CTKM (hoặc ghi "không tìm thấy CTKM đang chạy")?
- [ ] Ngày lỗi đã quét lại 1 lần; còn lỗi thì ghi rõ kèm link?
- [ ] Mọi giá lấy từ output script, có thời điểm quét và link? Không nhắc ghế cửa sổ? Không tự thanh toán?
