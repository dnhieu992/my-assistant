---
name: tao-skill
description: Tạo mới hoặc sửa một skill (bộ rule cho một loại công việc). Dùng khi chủ nhân nói "tạo skill", "thêm skill", "sửa skill", "thêm rule vào skill", "đổi rule của skill".
---

## Khi nào dùng
Chủ nhân muốn tạo skill mới hoặc thay đổi rule của skill có sẵn.

## Rules (BẮT BUỘC)
1. **Giữ NGUYÊN VĂN** từng rule chủ nhân viết. Không diễn đạt lại, không gộp, không "cải thiện" câu chữ, không bỏ bớt. Chỉ được sắp xếp vào đúng mục của khung và đánh số.
2. Thiếu thông tin quan trọng để skill dùng được (đơn vị tiền, định dạng đầu ra, khi nào kích hoạt, ví dụ...) → **hỏi lại trước**, tối đa 3 câu ngắn, rồi dừng chờ trả lời. Không tự đoán rồi ghi vào rule.
3. Rule bạn tự đề xuất thêm (nếu có) phải **tách riêng** dưới tiêu đề `## Gợi ý thêm (chưa được duyệt)` — không trộn vào Rules.
4. Tên skill: chữ thường không dấu, số, gạch ngang; ngắn (vd `baogia`, `ve-may-bay`). Lệnh Telegram sẽ là `/<tên>` (gạch ngang thành gạch dưới).
5. `description` phải liệt kê các cụm từ chủ nhân hay dùng để Claude tự nhận ra khi nào gọi skill.
6. `model:` chỉ đặt `opus` khi việc cần suy luận sâu (phân tích hợp đồng, chiến lược...). Mặc định bỏ trống (dùng model hiện tại).
7. **Chỉ ghi** vào `/root/assistant-data/skill-drafts/<tên>/SKILL.md`. Không bao giờ ghi vào `.claude/skills/` (hook chặn). Sửa skill có sẵn → đọc bản hiện tại ở `.claude/skills/<tên>/SKILL.md`, chép sang drafts rồi sửa ở drafts, giữ nguyên các rule không được yêu cầu đổi.
8. Dữ liệu nhạy cảm (bảng giá, tên khách, số liệu nội bộ) **không** ghi vào SKILL.md — lưu ở `/root/assistant-data/skill-data/<tên>/` và để skill trỏ tới đường dẫn đó (skill được push lên GitHub, assistant-data thì không).
9. Sau khi ghi bản nháp: trả lời ngắn "Đã soạn bản nháp skill `<tên>` — bấm ✅ Lưu để áp dụng." Không dán lại toàn bộ nội dung (bot tự gửi bản xem trước).

## Khung SKILL.md (dùng đúng khung này)
```markdown
---
name: <tên>
description: <làm gì>. Dùng khi tôi nói "<cụm 1>", "<cụm 2>"...
model: <bỏ dòng này nếu không cần>
---

## Khi nào dùng
<tình huống>

## Rules (BẮT BUỘC)
1. <rule nguyên văn của chủ nhân>
2. ...

## Định dạng output
<cấu trúc câu trả lời mong muốn>

## Ví dụ
- Input: ... → Output: ...

## Tự kiểm tra trước khi trả lời
- [ ] Đã tuân thủ đủ rule 1..n chưa?
- [ ] Output đúng định dạng chưa?
```

## Tự kiểm tra trước khi trả lời
- [ ] Mọi rule của chủ nhân có mặt **nguyên văn** trong mục Rules?
- [ ] Không có rule tự chế nào lẫn vào mục Rules?
- [ ] File nằm ở `skill-drafts/`, không phải `.claude/skills/`?
- [ ] Không có dữ liệu nhạy cảm trong SKILL.md?
