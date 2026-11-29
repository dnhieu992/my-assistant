import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Bot, InlineKeyboard, type Context } from 'grammy';
import { Agent, type Incoming } from './agent.js';
import type { Config } from './config.js';
import { fmtBytes, freeDiskBytes } from './housekeeping.js';
import type { Memory } from './memory.js';
import { toCommand, type Skills } from './skills.js';
import type { StateStore } from './state.js';
import { Tracker } from './tracker.js';
import { sendMarkdown } from './telegram/send.js';

const BUILTIN_COMMANDS: [string, string][] = [
  ['new', 'Bắt đầu cuộc trò chuyện mới (giữ trí nhớ)'],
  ['stop', 'Dừng lượt đang chạy'],
  ['status', 'Trạng thái bot'],
  ['model', 'Xem/đổi model: /model opus|sonnet|haiku'],
  ['skills', 'Danh sách skill'],
  ['skill', 'Xem nội dung skill: /skill <tên>'],
  ['undo', 'Hoàn tác skill gần nhất (/undo memory: hoàn tác memory)'],
  ['memory', 'Xem hồ sơ và việc đang mở'],
  ['tasks', 'Danh sách việc đang mở'],
  ['forget', 'Xoá một ký ức: /forget <nội dung>'],
  ['theodoi', 'Danh sách vé đang theo dõi giá'],
  ['help', 'Hướng dẫn'],
];
const BUILTIN = new Set([...BUILTIN_COMMANDS.map(([c]) => c), 'start']);
const MODELS = ['opus', 'sonnet', 'haiku'];

export interface BotDeps {
  cfg: Config;
  store: StateStore;
  memory: Memory;
  skills: Skills;
}

export function createBot({ cfg, store, memory, skills }: BotDeps) {
  const bot = new Bot(cfg.botToken);
  const startedAt = Date.now();
  const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Asia/Ho_Chi_Minh' });
  /** Bản nháp skill đang chờ người dùng gửi nội dung sửa (sau khi bấm ✏️). */
  let awaitingDraftEdit: string | undefined;
  const tracker = new Tracker(cfg, bot.api, store, memory);

  const agent = new Agent({
    api: bot.api,
    chatId: cfg.ownerId,
    cfg,
    store,
    memory,
    skills,
    afterTurn: async (turnStartedAt) => {
      await memory.assertNoRemote();
      await memory.commit(`lượt chat ${new Date().toISOString()}`);
      await announceDrafts(turnStartedAt);
      await tracker.detectChanges();
      await askStaleTasks();
    },
  });

  async function announceDrafts(since: number) {
    for (const d of skills.listDrafts()) {
      if (d.mtimeMs < since) continue;
      const preview = skills.draftPreview(d.name);
      const text = preview.length > 3800 ? `${preview.slice(0, 3800)}\n…(cắt bớt)` : preview;
      await bot.api.sendMessage(cfg.ownerId, text, {
        reply_markup: new InlineKeyboard()
          .text('✅ Lưu', `draft:save:${d.name}`)
          .text('✏️ Sửa', `draft:edit:${d.name}`)
          .text('🗑 Bỏ', `draft:drop:${d.name}`),
      });
    }
  }

  async function askStaleTasks() {
    const now = Date.now();
    for (const t of memory.staleTasks(cfg.staleTaskDays)) {
      const asked = store.state.staleAsked[t.slug] ?? 0;
      if (now - asked < 3 * 86_400_000) continue; // không hỏi lại trong 3 ngày
      store.update((s) => (s.staleAsked[t.slug] = now));
      await bot.api.sendMessage(
        cfg.ownerId,
        `🗂 Việc "${t.title}" đã ${cfg.staleTaskDays}+ ngày không đụng tới (cập nhật ${t.updated ?? '?'}). Còn cần không?`,
        {
          reply_markup: new InlineKeyboard()
            .text('📌 Giữ', `task:keep:${t.slug}`)
            .text('✅ Xong', `task:done:${t.slug}`)
            .text('🗑 Bỏ', `task:drop:${t.slug}`),
        },
      );
    }
  }

  async function syncCommands() {
    const skillCmds = skills
      .list()
      .map((s) => [toCommand(s.name), `🧩 ${s.description || s.name}`.slice(0, 250)] as [string, string])
      .filter(([c]) => /^[a-z0-9_]{1,32}$/.test(c) && !BUILTIN.has(c));
    await bot.api.setMyCommands(
      [...BUILTIN_COMMANDS, ...skillCmds].map(([command, description]) => ({ command, description })),
    );
  }

  // ---- Chỉ chủ nhân, chỉ chat riêng ----
  bot.use(async (ctx, next) => {
    if (ctx.from?.id !== cfg.ownerId || (ctx.chat && ctx.chat.type !== 'private')) {
      console.warn(`bỏ qua update từ ${ctx.from?.id} (${ctx.from?.username ?? '?'})`);
      return;
    }
    await next();
  });

  const arg = (ctx: Context) => (typeof ctx.match === 'string' ? ctx.match.trim() : '');

  bot.command(['start', 'help'], (ctx) =>
    ctx.reply(
      [
        'Trợ lý cá nhân — chạy trên Claude Code.',
        '',
        '• Chat bình thường: Claude tự chọn skill phù hợp.',
        '• /<tên_skill> <yêu cầu>: ép dùng skill đó.',
        '• "tạo skill <tên>, rule: ..." để tạo skill mới.',
        '• "nhớ là ..." để lưu vào hồ sơ.',
        '',
        ...BUILTIN_COMMANDS.map(([c, d]) => `/${c} — ${d}`),
      ].join('\n'),
    ),
  );

  bot.command('new', async (ctx) => {
    if (agent.busy) return ctx.reply('Đang chạy một lượt — /stop trước rồi /new.');
    store.update((s) => (s.sessionId = undefined));
    await ctx.reply('🆕 Đã bắt đầu cuộc trò chuyện mới. Trí nhớ dài hạn vẫn giữ nguyên.');
  });

  bot.command('stop', async (ctx) => {
    const r = agent.stop();
    if (!r.stopped) return ctx.reply(r.dropped ? `Đã bỏ ${r.dropped} tin trong hàng đợi.` : 'Không có gì đang chạy.');
    await ctx.reply(
      `⏹ Đã dừng.${r.lastStep ? `\nBước cuối: ${r.lastStep}` : ''}${r.dropped ? `\nĐã bỏ ${r.dropped} tin đang chờ.` : ''}`,
    );
  });

  bot.command('status', async (ctx) => {
    const s = store.state;
    const up = Math.round((Date.now() - startedAt) / 60000);
    const retry = s.pendingRetry
      ? `${s.pendingRetry.armed ? 'hẹn chạy lại' : 'chờ xác nhận'} lúc ${new Date(s.pendingRetry.at).toLocaleTimeString('vi-VN', { hour12: false })}`
      : 'không';
    await ctx.reply(
      [
        `Trạng thái: ${agent.busy ? `đang chạy (${agent.queued} tin chờ)` : 'rảnh'}`,
        `Phiên: ${s.sessionId ? s.sessionId.slice(0, 8) : '(mới)'}`,
        `Model: ${s.model}`,
        `Hết lượt / chạy lại: ${retry}`,
        `Uptime: ${Math.floor(up / 60)}h${up % 60}m`,
        `Disk trống: ${fmtBytes(freeDiskBytes())} · RAM trống: ${fmtBytes(os.freemem())}`,
        `Skill: ${skills.list().length} · Việc đang mở: ${memory.openTasks().length}`,
      ].join('\n'),
    );
  });

  bot.command('model', async (ctx) => {
    const m = arg(ctx).toLowerCase();
    if (!m) return ctx.reply(`Model hiện tại: ${store.state.model}\nĐổi: /model opus | sonnet | haiku`);
    if (!MODELS.includes(m)) return ctx.reply(`Không hỗ trợ "${m}". Chọn: ${MODELS.join(', ')}`);
    store.update((s) => (s.model = m));
    await ctx.reply(`✅ Đã chuyển sang ${m}. (Skill có khai báo model riêng vẫn dùng model của nó.)`);
  });

  bot.command('skills', async (ctx) => {
    const list = skills.list();
    if (!list.length) return ctx.reply('Chưa có skill nào. Nhắn "tạo skill <tên>, rule: ..." để tạo.');
    await ctx.reply(
      list.map((s) => `/${toCommand(s.name)}${s.model ? ` [${s.model}]` : ''}\n   ${s.description}`).join('\n\n'),
    );
  });

  bot.command('skill', async (ctx) => {
    const name = arg(ctx);
    if (!name) return ctx.reply('Dùng: /skill <tên>');
    const body = skills.read(name);
    if (!body) return ctx.reply(`Không có skill "${name}".`);
    await ctx.reply(body.length > 4000 ? `${body.slice(0, 3990)}\n…` : body);
  });

  bot.command('undo', async (ctx) => {
    if (arg(ctx).toLowerCase() === 'memory') {
      await memory.assertNoRemote();
      return ctx.reply(await memory.undoLast());
    }
    const sha = store.state.skillCommits[store.state.skillCommits.length - 1];
    if (!sha) return ctx.reply('Không có thay đổi skill nào do bot tạo để hoàn tác.');
    try {
      const r = await skills.revert(sha);
      store.update((s) => s.skillCommits.pop());
      await syncCommands();
      await ctx.reply(`↩️ Đã hoàn tác "${r.subject}".${r.pushed ? '' : `\n⚠️ Chưa push được: ${r.pushError}`}`);
    } catch (e) {
      await ctx.reply(`❌ Không hoàn tác được: ${(e as Error).message}`);
    }
  });

  bot.command('memory', async (ctx) => {
    const ctxText = memory.buildContext();
    await ctx.reply(ctxText.length > 4000 ? `${ctxText.slice(0, 3990)}\n…` : ctxText);
  });

  bot.command('tasks', async (ctx) => {
    const open = memory.openTasks();
    if (!open.length) return ctx.reply('Không có việc nào đang mở.');
    await ctx.reply(open.map((t) => `• ${t.title}\n   ${t.slug} · cập nhật ${t.updated ?? '?'}`).join('\n'));
  });

  bot.command('forget', async (ctx) => {
    const what = arg(ctx);
    if (!what) return ctx.reply('Dùng: /forget <điều cần quên>');
    submit(ctx, {
      text: `Hãy xoá khỏi trí nhớ (profile.md / tasks / journal.md) thông tin sau: "${what}". Chỉ xoá đúng phần đó, rồi báo lại chính xác đã xoá gì ở file nào.`,
      files: [],
    });
  });

  bot.command('theodoi', async (ctx) => {
    const act = tracker.store.active();
    const kb = new InlineKeyboard();
    for (const s of act) kb.text(`📊 ${s.title}`.slice(0, 60), `trk:full:${s.id}`).text('🗑', `trk:stop:${s.id}`).row();
    await ctx.reply(tracker.listActiveText(), act.length ? { reply_markup: kb } : {});
  });

  // ---- Nút bấm ----
  bot.callbackQuery(/^trk:(done|stop|full):([a-z0-9-]+)$/, async (ctx) => {
    const [, action, id] = ctx.match!;
    await ctx.answerCallbackQuery();
    if (action === 'full') {
      await sendMarkdown(bot.api, cfg.ownerId, tracker.full(id));
      return;
    }
    await ctx.editMessageReplyMarkup().catch(() => {});
    const spec = await tracker.finish(id, action === 'done' ? 'done' : 'stopped', true);
    if (!spec) return ctx.reply('Không tìm thấy theo dõi này.');
    if (action === 'done') {
      submit(ctx, {
        text: `Tôi vừa bấm ✅ Chốt cho theo dõi vé "${spec.title}" (bot đã dừng theo dõi và ghi 1 dòng "Chốt: ..." vào journal.md). Hỏi ngắn tôi đã mua chuyến nào (ngày, giờ, hãng, giá) nếu chưa rõ; khi tôi trả lời thì bổ sung chi tiết vào đúng dòng đó trong journal.md.`,
        files: [],
      });
    }
  });

  bot.callbackQuery('retry:yes', async (ctx) => {
    const ok = agent.armRetry();
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup();
    await ctx.reply(ok ? '⏰ Đã hẹn — đến giờ mở lượt bot sẽ tự chạy lại.' : 'Không còn yêu cầu nào để chạy lại.');
  });
  bot.callbackQuery('retry:no', async (ctx) => {
    agent.cancelRetry();
    await ctx.answerCallbackQuery('Đã bỏ');
    await ctx.editMessageReplyMarkup();
  });

  bot.callbackQuery(/^draft:(save|edit|drop):([a-z0-9-]+)$/, async (ctx) => {
    const [, action, name] = ctx.match!;
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
    if (action === 'save') {
      try {
        const r = await skills.saveDraft(name);
        store.update((s) => s.skillCommits.push(r.sha));
        await syncCommands();
        const diff = r.diff.length > 3000 ? `${r.diff.slice(0, 3000)}\n…` : r.diff;
        await ctx.reply(
          `✅ Đã lưu skill "${name}" (commit ${r.sha.slice(0, 7)}). Gọi bằng /${toCommand(name)}${r.pushed ? '' : `\n⚠️ Chưa push được: ${r.pushError}`}`,
        );
        await ctx.reply(diff);
      } catch (e) {
        await ctx.reply(`❌ ${(e as Error).message}`);
      }
    } else if (action === 'edit') {
      awaitingDraftEdit = name;
      await ctx.reply(`✏️ Gửi nội dung cần sửa cho bản nháp "${name}".`);
    } else {
      skills.discardDraft(name);
      await ctx.reply(`🗑 Đã bỏ bản nháp "${name}".`);
    }
  });

  bot.callbackQuery(/^task:(keep|done|drop):([\w.-]+)$/, async (ctx) => {
    const [, action, slug] = ctx.match!;
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
    if (action === 'keep') {
      memory.touchTask(slug, today());
      await memory.commit(`giữ việc ${slug}`);
      await ctx.reply('📌 Đã giữ, đặt lại mốc 14 ngày.');
    } else {
      const verb = action === 'done' ? 'đã XONG' : 'BỎ (không làm nữa)';
      submit(ctx, {
        text: `Đóng việc "${slug}" (${memory.tasksDir}/${slug}.md): việc này ${verb}. Theo quy tắc memory: ghi 1 dòng tóm tắt kết quả vào journal.md rồi xoá file task. Nếu chưa rõ kết quả cuối thì ghi theo những gì file task có.`,
        files: [],
      });
    }
  });

  // ---- Tin nhắn ----
  function submit(ctx: Context, msg: Incoming) {
    const r = agent.submit(msg);
    if (r === 'queued') void ctx.reply('📥 Đã nhận — sẽ gộp vào lượt kế tiếp.').catch(() => {});
  }

  function maybeDraftEdit(text: string): string {
    if (!awaitingDraftEdit) return text;
    const name = awaitingDraftEdit;
    awaitingDraftEdit = undefined;
    return `Sửa bản nháp skill "${name}" (${cfg.draftsDir}/${name}/SKILL.md) theo yêu cầu sau, giữ nguyên văn các rule tôi viết, rồi ghi lại bản nháp:\n\n${text}`;
  }

  async function downloadFile(ctx: Context, fileId: string, suggestedName: string): Promise<string | undefined> {
    if (freeDiskBytes() < cfg.minFreeDiskBytes) {
      await ctx.reply(`⚠️ Disk còn ${fmtBytes(freeDiskBytes())} — tạm không nhận file. Hãy dọn bớt.`);
      return undefined;
    }
    const file = await ctx.api.getFile(fileId);
    if (!file.file_path) return undefined;
    const res = await fetch(`https://api.telegram.org/file/bot${cfg.botToken}/${file.file_path}`);
    if (!res.ok) throw new Error(`Tải file lỗi: HTTP ${res.status}`);
    const dir = path.join(cfg.inboxDir, today());
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const safe = suggestedName.replace(/[^\w.\-]+/g, '_').slice(-80) || 'file';
    const dest = path.join(dir, `${Date.now()}-${safe}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return dest;
  }

  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text;
    const cmd = text.match(/^\/([a-zA-Z0-9_]+)(?:@\w+)?\s*([\s\S]*)$/);
    if (cmd) {
      const skill = skills.findByCommand(cmd[1]);
      if (!skill) return ctx.reply(`Không có lệnh hay skill "/${cmd[1]}". Xem /skills hoặc /help.`);
      return submit(ctx, { text: cmd[2] || '(không có thêm yêu cầu)', files: [], forcedSkill: skill.name });
    }
    submit(ctx, { text: maybeDraftEdit(text), files: [] });
  });

  bot.on(['message:photo', 'message:document'], async (ctx) => {
    try {
      const m = ctx.message;
      let saved: string | undefined;
      if (m.photo) {
        const p = m.photo[m.photo.length - 1];
        saved = await downloadFile(ctx, p.file_id, 'photo.jpg');
      } else if (m.document) {
        if ((m.document.file_size ?? 0) > 20 * 1024 * 1024) return ctx.reply('File > 20MB — Telegram bot không tải được.');
        saved = await downloadFile(ctx, m.document.file_id, m.document.file_name ?? 'file');
      }
      if (!saved) return;
      const caption = m.caption ?? '';
      const cmd = caption.match(/^\/([a-zA-Z0-9_]+)\s*([\s\S]*)$/);
      const skill = cmd ? skills.findByCommand(cmd[1]) : undefined;
      submit(ctx, {
        text: skill ? cmd![2] : maybeDraftEdit(caption || 'Tôi gửi file này, hãy xem và hỏi tôi cần làm gì nếu chưa rõ.'),
        files: [saved],
        forcedSkill: skill?.name,
      });
    } catch (e) {
      await ctx.reply(`❌ Không nhận được file: ${(e as Error).message}`);
    }
  });

  bot.on('message', (ctx) => ctx.reply('Bản này mới nhận chữ, ảnh và file. Voice sẽ có ở bản 2.'));

  bot.catch((err) => console.error('bot error', err.error));

  return { bot, agent, syncCommands, tracker };
}
