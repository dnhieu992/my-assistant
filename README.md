# my-assistant

Trợ lý cá nhân qua Telegram, chạy trên **Claude Code CLI** của VPS (dùng gói subscription, không API key). Một người dùng duy nhất.

```
Telegram ──► bot (grammY, systemd) ──► claude -p --resume <session> --output-format stream-json
                │                              │  cwd = workspace/  (CLAUDE.md, .claude/skills, hook guard)
                │                              ▼
                └── ~/assistant-data/  (memory git nội bộ, state, inbox, skill-drafts — KHÔNG vào repo)
```

## Tính năng (v1)

| | |
|---|---|
| Chat | Một phiên liên tục, `/new` để làm mới. Tin nhắn tiến độ theo từng bước, rồi câu trả lời cuối (tự cắt > 4096 ký tự). |
| Hàng đợi | Tin gửi khi đang chạy được gộp vào lượt kế tiếp. `/stop` dừng ngay. Timeout 10 phút/lượt. |
| Skill | Claude tự chọn; `/<tên_skill> ...` để ép. Footer `🧩 skill: ...` do bot tự thêm (lấy từ stream, không nhờ Claude tự khai). |
| Tạo skill | Nhắn "tạo skill …" → skill `tao-skill` ghi bản nháp → nút ✅ Lưu / ✏️ Sửa / 🗑 Bỏ → commit + push. `/undo` để hoàn tác. |
| Trí nhớ | 3 tầng: `profile.md` (mãi mãi), `tasks/*.md` (việc dở, 14 ngày không đụng → hỏi), `journal.md` (1 dòng/việc). |
| Hết lượt | Báo giờ mở lại, nút ✅ để tự chạy lại khi mở. |
| Model | Mặc định sonnet, `/model opus|sonnet|haiku`; skill có thể khai `model:` riêng. |
| Theo dõi giá vé | "theo dõi thêm đi" → bot tự quét 07:15 mỗi ngày (không gọi Claude), so sánh với các lần trước, nút ✅ Chốt / 🗑 Xoá / 📊 Chi tiết; chạy bù nếu lỡ giờ; tự dừng khi hết ngày bay. |
| File | Ảnh, PDF, tài liệu → `~/assistant-data/inbox/` (tự xoá sau 7 ngày). |
| Vận hành | `/status`, thông báo khi khởi động/sự cố, tự dọn phiên cũ > 30 ngày, cảnh báo disk < 2G. |

Lệnh: `/new /stop /status /model /skills /skill <tên> /undo [memory] /memory /tasks /forget <...> /theodoi /help`

## An toàn

Bot chạy bằng **root** với `IS_SANDBOX=1` + `--dangerously-skip-permissions` (quyết định có chủ đích). Bù lại:

- **Whitelist**: chỉ trả lời `TELEGRAM_OWNER_ID`, chỉ chat riêng.
- **Hook PreToolUse** (`workspace/.claude/hooks/guard.mjs`) chặn: push/remote/exfil `assistant-data`, `rm -r` vùng hệ thống & các dự án khác, `DROP/TRUNCATE`, `docker rm/stop/prune/down`, `systemctl stop|restart` dịch vụ, `pm2 delete`, reboot, mkfs/dd, sửa hook/settings, ghi thẳng vào `.claude/skills`. Đây là lớp *best effort* theo mẫu lệnh, không phải sandbox.
- **Memory không bao giờ rời VPS** (4 lớp): repo không remote + bot kiểm tra lúc khởi động và sau mỗi lượt (có remote → dừng, exit 78, không tự restart) · `pre-push` hook luôn `exit 1` + `push.default=nothing` · hook guard · rule trong `CLAUDE.md`.

## Cài đặt trên VPS (lần đầu)

```bash
git clone git@github.com:dnhieu992/my-assistant.git /root/my-assistant
cd /root/my-assistant
cp .env.example .env && chmod 600 .env   # điền TELEGRAM_BOT_TOKEN, TELEGRAM_OWNER_ID
export PATH=/root/.nvm/versions/node/v25.9.0/bin:$PATH
npm ci && npm run build && npm prune --omit=dev
cp deploy/assistant.service /etc/systemd/system/assistant.service
systemctl daemon-reload && systemctl enable --now assistant
journalctl -u assistant -f
```

## Phát triển & deploy

```bash
# trên máy local
npm install && npm test
git pull --rebase   # bot có thể đã commit skill trên VPS
git push
# deploy
ssh -i ~/.ssh/vietnix-vps root@14.225.220.202 'bash /root/my-assistant/deploy/deploy.sh'
```

Log: `journalctl -u assistant -n 200`. Backup memory về máy:
`rsync -a -e "ssh -i ~/.ssh/vietnix-vps" root@14.225.220.202:/root/assistant-data/ ./assistant-data-backup/`

## Cấu trúc

```
src/index.ts         khởi động, kiểm tra memory, dọn dẹp định kỳ
src/bot.ts           lệnh, nút bấm, whitelist, nhận file
src/agent.ts         lượt chạy: hàng đợi/gộp, tiến độ, hết lượt, footer skill
src/claude.ts        spawn claude -p, đọc stream-json, timeout/kill
src/memory.ts        trí nhớ 3 tầng + git nội bộ
src/skills.ts        skill, bản nháp, commit/push/revert
src/tracking.ts      theo dõi giá: lưu lịch sử, snapshot, báo cáo so sánh
src/tracker.ts       lịch quét hằng ngày, chạy bù, tự dừng, chốt/xoá
workspace/CLAUDE.md  rule chung (thứ tự ưu tiên, bảo mật, trí nhớ)
workspace/.claude/   settings (hook) + skills/
deploy/              systemd unit, deploy.sh
```

## Bản 2 (chưa làm)

Voice (speech-to-text), các tác vụ theo lịch khác (nhắc việc, báo cáo sáng, hỏi việc cũ theo giờ cố định), mỗi topic Telegram một phiên.
