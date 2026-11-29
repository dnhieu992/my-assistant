import type { Api } from 'grammy';

/**
 * Một tin nhắn trạng thái được cập nhật theo từng bước Claude làm,
 * tối đa 1 lần / 2 giây (tránh rate limit editMessage của Telegram).
 */
export class ProgressMessage {
  private messageId?: number;
  private lines: string[] = [];
  private dirty = false;
  private timer?: NodeJS.Timeout;
  private startedAt = Date.now();
  private closed = false;

  constructor(private api: Api, private chatId: number, private header = '⏳ Đang xử lý...') {}

  async start() {
    try {
      const m = await this.api.sendMessage(this.chatId, this.header);
      this.messageId = m.message_id;
    } catch (e) {
      console.error('progress start', e);
    }
    this.timer = setInterval(() => void this.flush(), 2000);
  }

  add(line: string) {
    if (this.lines[this.lines.length - 1] === line) return;
    this.lines.push(line);
    if (this.lines.length > 12) this.lines = ['…', ...this.lines.slice(-11)];
    this.dirty = true;
  }

  private render() {
    const secs = Math.round((Date.now() - this.startedAt) / 1000);
    return `${this.header} (${secs}s)\n${this.lines.join('\n')}`.slice(0, 4000);
  }

  private async flush() {
    if (!this.dirty || !this.messageId || this.closed) return;
    this.dirty = false;
    try {
      await this.api.editMessageText(this.chatId, this.messageId, this.render());
    } catch {
      /* "message is not modified" hoặc bị rate limit: bỏ qua */
    }
  }

  /** Lấy danh sách bước gần nhất (dùng khi báo /stop đã dừng ở đâu). */
  lastStep(): string | undefined {
    return this.lines[this.lines.length - 1];
  }

  async finish() {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.messageId) {
      try {
        await this.api.deleteMessage(this.chatId, this.messageId);
      } catch {
        /* bỏ qua */
      }
    }
  }
}
