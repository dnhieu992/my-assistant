---
name: ve-may-bay
description: Tìm và so sánh giá vé máy bay rẻ nhất (một ngày hoặc cả khoảng ngày), đánh dấu giá khuyến mãi, gửi link để đặt. Dùng khi tôi nói "tìm vé", "giá vé", "vé máy bay", "vé rẻ nhất", "đặt vé", "bay từ ... đến ...", "từ ngày ... đến ngày ...", "đặt vé cho gia đình", "khuyến mãi vé", "theo dõi vé", "theo dõi thêm", "chốt vé", "xoá theo dõi".
---

## Khi nào dùng
Chủ nhân muốn tìm / so sánh / đặt vé máy bay. Mục đích: **đặt được vé rẻ nhất**.

## Rules (BẮT BUỘC) — nguyên văn của chủ nhân
1. lúc hoir tôi sẽ nói rõ timf gía vé rẻ nhất cho tôi, chỉ đặt cho mình tôi chiều đi tù A đến B , chỉ đặt một chiều: bạn đi scan vé tất cả các hãng, tất cả khung giờ, ưu tiên vị trí gânf cửa sổ , so sánh và dưa tôi các option giá rẻ nhất theo các khung giờ từ 7=> 12h, từ 12h=> 22:00 và từ 22:00 tới 07:00
2. nếu tôi nói đặt vé chho gia định gồm tôi, con nhỏ và .... thì chỉ scan vé của vietnam airline, khung giờ từ 10h tới 18:00  trả về 3 vé rẻ nhất ở các khung giờ cách nhau tầm 4h
3. thông hường tôi sẽ không nói rõ ngày mua vé cụ thể mà chỉ scan từ ngày đến ngày thôi, nên phải trả về theo cả ngày nữa. và có cách nào scan được khuyến mãi không
4. nhiều lúc search toi sẽ chưa mua ngay lập tức tôi sẽ gõ theo dõi nó thêm đi, thì tôi muốn mỗi ngày bạn vào làm việc tương tự sau đó so sánh với các ngày trước đó, và đưa cho tôi kết quả cho tới khi tôi nói chốt rồi hoặc xoá theo dõi việc này đi
5. với skill tìm giá vé hiện tại chỉ mỗi scan ở vietnamairline , tôi muôsn tìm thêm các nguồn mua khác liên kết với vietnam airline nữa để xem có ưu đãi hơn không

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

- **Theo dõi hằng ngày** (rule 4): **bot tự quét lúc 07:15 mỗi ngày** (không gọi Claude), so sánh với lần trước + mức thấp nhất từng thấy, gửi tóm tắt kèm nút ✅ Chốt / 🗑 Xoá theo dõi / 📊 Xem đầy đủ. Lỡ giờ (bot tắt) thì chạy bù trong ngày. Ngày bay đã qua tự bỏ; hết ngày → tự dừng, ghi nhật ký "hết hạn, chưa mua". Việc của Claude chỉ là **tạo / chốt / xoá** theo dõi (xem mục dưới).

- **Nguồn mua khác** (rule 5) — chủ nhân chọn ngày 2026-11-29: (A) so giá các nơi bán cùng chuyến trên trang "Tùy chọn đặt vé" của Google Flights cho **3 chuyến rẻ nhất**, áp dụng cho vé gia đình, vé cá nhân và báo cáo theo dõi; (C) tìm mã giảm giá / ưu đãi đang chạy.
  - **(A) ĐANG THỬ NGHIỆM — CHƯA BẬT.** Không dùng `--sellers`. Nếu được hỏi: nói thật là tính năng so giá theo nơi bán đang được kiểm tra, chưa dùng được.
  - **(C) Bật**: mỗi lần tìm vé, ngoài CTKM của hãng, tìm thêm (WebSearch, mode standard, 1–2 lần) **mã giảm giá / ưu đãi đang còn hiệu lực cho vé của hãng đó** tại các nơi bán phổ biến ở VN: Traveloka, Trip.com, Agoda, MoMo/ZaloPay/VNPay, thẻ ngân hàng. Mỗi ưu đãi ghi: nơi áp dụng, mức giảm, điều kiện (giá trị tối thiểu, thẻ, chặng/ngày bay), hạn, nguồn. Không chắc còn hiệu lực → ghi "chưa xác nhận". Không bịa mã.
  - Mục output: `🏪 Mua ở đâu rẻ hơn` (sau phần CTKM của hãng).

## Theo dõi giá (rule 4) — việc của Claude
**Bắt đầu** — khi chủ nhân nói "theo dõi thêm đi", "theo dõi vé này"... (thường ngay sau một lần tìm vé):
1. Lấy tham số của lần tìm gần nhất (chặng, khoảng ngày, chế độ, số khách). Không rõ → hỏi.
2. Tạo/cập nhật task memory cho chuyến này (nếu chưa có), vd `tasks/ve-sgn-han-tet.md`.
3. Ghi file `/root/assistant-data/tracking/<id>.json` (id = chữ thường, số, gạch ngang; thường trùng slug task):
   ```json
   {
     "id": "ve-sgn-han-tet",
     "title": "Vé SGN→HAN 26/12–08/01",
     "mode": "personal",
     "from": "SGN",
     "to": "HAN",
     "date_from": "2026-12-26",
     "date_to": "2027-01-08",
     "adults": 1,
     "children": 0,
     "infants": 0,
     "task_slug": "ve-sgn-han-tet",
     "status": "active",
     "created": "2026-11-29"
   }
   ```
   **Không** tự thêm trường `history` — bot tự quét mốc ban đầu ngay sau lượt này và lưu lịch sử.
4. Trả lời ngắn: "👀 Đã bật theo dõi <title> — mỗi sáng 07:15 sẽ gửi so sánh giá. Nói *chốt* hoặc *xoá theo dõi* để dừng."

**Chốt / Xoá** — khi chủ nhân nói "chốt vé … rồi", "đã mua vé …", "xoá theo dõi …", "thôi không theo dõi nữa":
1. Tìm file theo dõi tương ứng trong `/root/assistant-data/tracking/` (đọc `title`, chỉ xét `status: "active"`). Nhiều file khớp → hỏi lại.
2. Chỉ sửa trường `status` thành `"done"` (chốt/đã mua) hoặc `"stopped"` (xoá theo dõi). **Không** xoá file, **không** tự ghi journal hay xoá task — bot sẽ tự ghi 1 dòng journal và xoá task liên quan ngay sau lượt này.
3. Chốt mà chủ nhân có nói đã mua chuyến nào → sau khi bot ghi journal, bổ sung chi tiết chuyến vào dòng "Chốt: <title>" trong journal.md (ở lượt sau hoặc khi được hỏi). Chưa nói → hỏi ngắn "Bạn mua chuyến nào (ngày, giờ, hãng, giá)?".

**Hỏi tình hình** ("vé Tết giờ sao rồi?") → đọc file theo dõi (`history[]`: mỗi lần quét có `overall` rẻ nhất, `by_date`) và `<id>.latest.json` (lần quét gần nhất đầy đủ), trả lời từ dữ liệu đó; cần giá mới ngay thì chạy script như tìm vé thường.

## Cách làm
1. Xác định: điểm đi/đến (mã IATA: Hà Nội=HAN, TP.HCM=SGN, Đà Nẵng=DAD, Phú Quốc=PQC, Nha Trang=CXR, Đà Lạt=DLI, Huế=HUI, Hải Phòng=HPH, Vinh=VII, Quy Nhơn=UIH, Cần Thơ=VCA...), **một ngày hoặc khoảng ngày** (YYYY-MM-DD, suy ra từ "tuần sau", "từ 18 đến 24/12", "cuối tháng 12"... theo thời điểm hiện tại). Thiếu điểm đi/đến hoặc ngày → hỏi.
2. Chọn chế độ: có "gia đình" / có con / nhiều người → `family` (rule 2); còn lại → `personal` (rule 1).
3. Chạy script **đúng MỘT lần** — **đặt `timeout: 420000` cho Bash tool**. Script quét tuần tự ~6–10 giây/ngày, **tự quét lại các ngày lỗi 2 vòng**, và tự dừng sau tối đa 6 phút (31 ngày có thể không quét hết):
   ```bash
   node .claude/skills/ve-may-bay/scan.mjs --mode personal --from HAN --to SGN --date 2026-12-20
   node .claude/skills/ve-may-bay/scan.mjs --mode personal --from HAN --to SGN --date-from 2026-12-18 --date-to 2026-12-24
   node .claude/skills/ve-may-bay/scan.mjs --mode family --from HAN --to SGN --date-from 2026-12-18 --date-to 2026-12-24 --adults 2 --children 1 --infants 0
   ```
   **Trong lúc script chạy**, song song tìm CTKM trên web (WebSearch, 1–2 lần tìm, mode standard) — không chờ script xong.
   Khoảng > 20 ngày → báo trước 1 câu "quét cả tháng mất khoảng 4–6 phút" rồi mới chạy.
4. Đọc JSON:
   - `groups[]`: top option theo khung giờ (toàn kỳ). `daily[]`: theo ngày. `cheapest_day` / `top3_days`.
   - **KHÔNG tự chạy lại script trong cùng lượt** (script đã tự quét lại; chạy thêm sẽ vượt giới hạn 10 phút của một lượt chat — sự cố 29/11).
   - `failed_dates` / `skipped_dates` còn ngày → trả kết quả phần đã quét được, ghi rõ "chưa quét được: <các ngày>" kèm link `urls_by_date`, và hỏi "Quét tiếp các ngày còn thiếu nhé?". Khi chủ nhân đồng ý (lượt sau) → chạy `--dates <các ngày đó>` (giữ nguyên tham số khác) rồi gộp với kết quả trước.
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
- [ ] Có mục `🏪 Mua ở đâu rẻ hơn` với mã giảm giá/ưu đãi của các nơi bán (hoặc ghi "không tìm thấy ưu đãi đang chạy")?
- [ ] Chỉ chạy script 1 lần trong lượt này? Ngày lỗi/thiếu đã ghi rõ kèm link và hỏi có quét tiếp không?
- [ ] Mọi giá lấy từ output script, có thời điểm quét và link? Không nhắc ghế cửa sổ? Không tự thanh toán?
- [ ] Theo dõi: file JSON đúng định dạng (from/to in hoa, ngày YYYY-MM-DD, status active, không có history)? Chốt/xoá: chỉ đổi `status`, không xoá file / không tự ghi journal?
