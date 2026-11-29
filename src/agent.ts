import type { Api } from 'grammy';
import { InlineKeyboard } from 'grammy';
import { describeTool, runClaude, type RunHandle, type RunResult } from './claude.js';
import type { Config } from './config.js';
import type { Memory } from './memory.js';
import type { Skills } from './skills.js';
import type { StateStore } from './state.js';
import { escapeHtml, mdToTelegramHtml, splitMarkdown } from './telegram/format.js';
import { ProgressMessage } from './telegram/progress.js';

export interface Incoming {
  text: string;
  files: string[];
  forcedSkill?: string;
}

export interface AgentDeps {
  api: Api;
  chatId: number;
  cfg: Config;
  store: StateStore;
  memory: Memory;
  skills: Skills;
  /** Chạy sau mỗi lượt (commit memory, phát hiện bản nháp skill, hỏi việc cũ...). */
  afterTurn: (turnStartedAt: number) => Promise<void>;
}

export const nowVN = () =>
  new Date().toLocaleString('vi-VN', { timeZone: process.env.TZ || 'Asia/Ho_Chi_Minh', hour12: false });

export function buildPrompt(batch: Incoming[]): { prompt: string; forcedSkill?: string } {
  const forcedSkill = batch.find((m) => m.forcedSkill)?.forcedSkill;
  const render = (m: Incoming) => {
    const files = m.files.length
      ? `\n[Tệp đính kèm — đọc bằng Read tool: ${m.files.join(', ')}]`
      : '';
    return `${m.text || '(không có chữ)'}${files}`;
  };
  let body =
    batch.length === 1
      ? render(batch[0])
      : `Tôi gửi ${batch.length} tin nhắn liên tiếp, hãy xử lý chung như một yêu cầu:\n\n` +
        batch.map((m, i) => `(${i + 1}) ${render(m)}`).join('\n\n');
  if (forcedSkill) {
    body = `BẮT BUỘC: gọi Skill tool với skill "${forcedSkill}" trước khi trả lời, rồi tuân thủ đầy đủ mọi rule của skill đó.\n\n${body}`;
  }
  return { prompt: body, forcedSkill };
}

export class Agent {
  private current?: { handle: RunHandle; progress: ProgressMessage };
  private pending: Incoming[] = [];
  private retryTimer?: NodeJS.Timeout;

  constructor(private d: AgentDeps) {}

  get busy() {
    return Boolean(this.current);
  }
  get queued() {
    return this.pending.length;
  }

  /** Nhận tin nhắn. Nếu đang chạy thì gom lại cho lượt kế tiếp. */
  submit(msg: Incoming): 'started' | 'queued' {
    if (this.current) {
      this.pending.push(msg);
      return 'queued';
    }
    void this.loop([msg]);
    return 'started';
  }

  /** Chạy một prompt dựng sẵn (dùng khi tự chạy lại sau khi hết lượt). */
  submitRaw(prompt: string, forcedSkill?: string) {
    if (this.current) {
      this.pending.push({ text: prompt, files: [], forcedSkill });
      return;
    }
    void this.guard(() => this.runTurn(prompt, forcedSkill)).then(() => this.drain());
  }

  /** /stop: dừng lượt đang chạy và bỏ hàng đợi. */
  stop(): { stopped: boolean; lastStep?: string; dropped: number } {
    const dropped = this.pending.length;
    this.pending = [];
    if (!this.current) return { stopped: false, dropped };
    const lastStep = this.current.progress.lastStep();
    this.current.handle.stop();
    return { stopped: true, lastStep, dropped };
  }

  private async loop(batch: Incoming[]) {
    const { prompt, forcedSkill } = buildPrompt(batch);
    await this.guard(() => this.runTurn(prompt, forcedSkill));
    await this.drain();
  }

  private async drain() {
    if (this.pending.length && !this.current) {
      const next = this.pending.splice(0);
      await this.loop(next);
    }
  }

  private async guard(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (e) {
      console.error('turn failed', e);
      await this.send(`❌ Lỗi nội bộ: ${(e as Error).message}`).catch(() => {});
    }
  }

  private systemContext() {
    const { cfg, memory } = this.d;
    return [
      `[Ngữ cảnh do bot tự cung cấp mỗi lượt]`,
      `Thời điểm hiện tại: ${nowVN()} (Asia/Ho_Chi_Minh)`,
      `Thư mục memory: ${cfg.memoryDir}`,
      `Thư mục bản nháp skill (chỉ ghi skill vào đây): ${cfg.draftsDir}/<tên-skill>/SKILL.md`,
      `Kênh: Telegram — câu trả lời sẽ được chuyển sang định dạng Telegram.`,
      '',
      memory.buildContext(),
    ].join('\n');
  }

  private async runTurn(prompt: string, forcedSkill?: string) {
    const { cfg, store, api, chatId } = this.d;
    const startedAt = Date.now();
    const progress = new ProgressMessage(api, chatId);
    await progress.start();
    void api.sendChatAction(chatId, 'typing').catch(() => {});

    const exec = (sessionId?: string) => {
      const handle = runClaude({
        bin: cfg.claudeBin,
        cwd: cfg.workspaceDir,
        prompt,
        model: store.state.model,
        sessionId,
        appendSystemPrompt: this.systemContext(),
        timeoutMs: cfg.turnTimeoutMs,
        onSession: (id) => store.update((s) => (s.sessionId = id)),
        onTool: (ev) => {
          const line = describeTool(ev);
          if (line) progress.add(line);
        },
      });
      this.current = { handle, progress };
      return handle.done;
    };

    let res: RunResult;
    try {
      res = await exec(store.state.sessionId);
      // Phiên cũ không còn (bị dọn/hỏng) → chạy lại với phiên mới.
      if (
        res.isError &&
        !res.killedReason &&
        store.state.sessionId &&
        /no conversation found|session.*not found|invalid session/i.test(`${res.text}\n${res.stderr}`)
      ) {
        store.update((s) => (s.sessionId = undefined));
        progress.add('↻ Phiên cũ không còn, mở phiên mới');
        res = await exec(undefined);
      }
    } finally {
      this.current = undefined;
      await progress.finish();
    }

    if (res.killedReason === 'timeout') {
      await this.send(
        `⏱ Quá ${Math.round(cfg.turnTimeoutMs / 60000)} phút, đã dừng.` +
          (progress.lastStep() ? `\nBước cuối: ${progress.lastStep()}` : '') +
          `\nPhiên vẫn được giữ — gõ "tiếp tục" để làm tiếp.`,
      );
    } else if (res.killedReason === 'stopped') {
      // /stop đã tự trả lời
    } else if (res.rateLimit) {
      const at = res.rateLimit.resetAt ?? Date.now() + 60 * 60_000;
      store.update((s) => (s.pendingRetry = { prompt, forcedSkill, at, armed: false }));
      const when = new Date(at).toLocaleString('vi-VN', { timeZone: process.env.TZ || 'Asia/Ho_Chi_Minh', hour12: false });
      await this.d.api.sendMessage(
        chatId,
        `⚠️ Gói subscription đã hết lượt.\n${res.rateLimit.resetAt ? 'Mở lại' : 'Ước tính mở lại'}: ${when}\n\nTự chạy lại yêu cầu này lúc đó nhé?`,
        { reply_markup: new InlineKeyboard().text('✅ Tự chạy lại', 'retry:yes').text('❌ Bỏ', 'retry:no') },
      );
    } else if (res.isError) {
      const detail = (res.text || res.stderr || `exit ${res.exitCode}`).trim().slice(-1500);
      await this.send(`❌ Claude báo lỗi:\n${detail}`);
    } else {
      await this.sendAnswer(res.text, footer(res.skills, forcedSkill));
    }

    try {
      await this.d.afterTurn(startedAt);
    } catch (e) {
      console.error('afterTurn', e);
    }
  }

  armRetry() {
    const r = this.d.store.state.pendingRetry;
    if (!r) return false;
    this.d.store.update((s) => (s.pendingRetry = { ...r, armed: true }));
    this.scheduleRetry();
    return true;
  }

  cancelRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.d.store.update((s) => (s.pendingRetry = undefined));
  }

  /** Đặt hẹn giờ cho lần chạy lại (gọi khi bấm ✅ và khi bot khởi động lại). */
  scheduleRetry() {
    const r = this.d.store.state.pendingRetry;
    if (!r?.armed) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const delay = Math.max(0, r.at - Date.now()) + 60_000; // trễ thêm 1 phút cho chắc
    this.retryTimer = setTimeout(() => {
      this.d.store.update((s) => (s.pendingRetry = undefined));
      void this.send('🔁 Đã mở lượt — đang chạy lại yêu cầu trước.');
      this.submitRaw(r.prompt, r.forcedSkill);
    }, Math.min(delay, 2 ** 31 - 1));
  }

  async send(text: string) {
    await this.d.api.sendMessage(this.d.chatId, text, { link_preview_options: { is_disabled: true } });
  }

  async sendAnswer(md: string, footerText?: string) {
    const chunks = splitMarkdown(md || '(trống)');
    for (let i = 0; i < chunks.length; i++) {
      const last = i === chunks.length - 1;
      let html = mdToTelegramHtml(chunks[i]);
      if (last && footerText) html += `\n\n<i>${escapeHtml(footerText)}</i>`;
      try {
        await this.d.api.sendMessage(this.d.chatId, html, {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        });
      } catch {
        // HTML lỗi → gửi chữ thuần
        await this.send(chunks[i] + (last && footerText ? `\n\n${footerText}` : ''));
      }
    }
  }
}

export function footer(skills: string[], forced?: string): string {
  const parts = [skills.length ? `🧩 skill: ${skills.join(', ')}` : '🧩 không dùng skill'];
  if (forced && !skills.includes(forced)) parts.push(`⚠️ đã yêu cầu skill "${forced}" nhưng không được dùng`);
  return parts.join(' · ');
}
