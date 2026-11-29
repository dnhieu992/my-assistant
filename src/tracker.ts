import path from 'node:path';
import { InlineKeyboard, type Api } from 'grammy';
import type { Config } from './config.js';
import type { Memory } from './memory.js';
import type { StateStore } from './state.js';
import { sendMarkdown } from './telegram/send.js';
import {
  dailyReport,
  fullReport,
  scanWithRetry,
  todayVN,
  toSnapshot,
  TrackingStore,
  validateSpec,
  vnd,
  type TrackSpec,
  type TrackStatus,
} from './tracking.js';

const RUN_AT = process.env.TRACKING_RUN_AT ?? '07:15';
const MAX_HISTORY = 90;

const nowHHMM = () =>
  new Date().toLocaleTimeString('en-GB', { timeZone: process.env.TZ || 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false });

export const trackKeyboard = (id: string) =>
  new InlineKeyboard().text('✅ Chốt', `trk:done:${id}`).text('🗑 Xoá theo dõi', `trk:stop:${id}`).row().text('📊 Xem đầy đủ', `trk:full:${id}`);

/**
 * Điều phối theo dõi vé: phát hiện spec mới (Claude ghi), quét mốc ban đầu,
 * quét hằng ngày lúc RUN_AT (chạy bù nếu lỡ giờ), tự dừng khi hết ngày bay, chốt/xoá.
 * Mọi lần quét chạy tuần tự (1 Chromium một lúc).
 */
export class Tracker {
  readonly store: TrackingStore;
  readonly scanScript: string;
  private chain: Promise<unknown> = Promise.resolve();
  private inFlight = new Set<string>();
  private warnedInvalid = new Set<string>();
  private ticking = false;

  constructor(
    private cfg: Config,
    private api: Api,
    private state: StateStore,
    private memory: Memory,
  ) {
    this.store = new TrackingStore(path.join(cfg.dataDir, 'tracking'));
    this.scanScript = path.join(cfg.skillsDir, 've-may-bay', 'scan.mjs');
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn, fn);
    this.chain = p.catch(() => {});
    return p;
  }

  private send(md: string, keyboard?: InlineKeyboard) {
    return sendMarkdown(this.api, this.cfg.ownerId, md, { keyboard }).catch((e) => console.error('tracker send', e));
  }

  /** Gọi sau mỗi lượt chat và mỗi phút: xử lý spec mới và spec Claude đổi trạng thái. */
  async detectChanges() {
    for (const spec of this.store.list()) {
      const err = validateSpec(spec);
      if (err) {
        if (!this.warnedInvalid.has(spec.id)) {
          this.warnedInvalid.add(spec.id);
          await this.send(`⚠️ File theo dõi \`${spec.id}\` không hợp lệ: ${err}`);
        }
        continue;
      }
      if ((spec.status === 'done' || spec.status === 'stopped') && !spec.ended_at) {
        await this.finish(spec.id, spec.status, false);
      } else if (spec.status === 'active' && !(spec.history ?? []).length && !this.inFlight.has(spec.id)) {
        this.inFlight.add(spec.id);
        await this.send(
          `👀 Bắt đầu theo dõi **${spec.title}**\nĐang quét mốc giá ban đầu… Sau đó mỗi ngày ${RUN_AT} mình sẽ quét lại và so sánh, cho tới khi bạn chốt hoặc xoá theo dõi.`,
        );
        void this.enqueue(() => this.process(spec.id, true)).finally(() => this.inFlight.delete(spec.id));
      }
    }
  }

  /** Tick mỗi phút: tới giờ thì chạy quét hằng ngày (một lần/ngày, chạy bù nếu bot vừa bật lại). */
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.detectChanges();
      const today = todayVN();
      if (nowHHMM() >= RUN_AT && this.state.state.lastTrackingRun !== today) {
        this.state.update((s) => (s.lastTrackingRun = today));
        for (const spec of this.store.active()) {
          if ((spec.history ?? []).some((h) => h.day === today)) continue; // đã quét hôm nay (vd mốc ban đầu)
          void this.enqueue(() => this.process(spec.id, false));
        }
      }
    } catch (e) {
      console.error('tracker tick', e);
    } finally {
      this.ticking = false;
    }
  }

  /** Quét một spec, lưu lịch sử, gửi báo cáo. */
  async process(id: string, baseline: boolean) {
    const spec = this.store.get(id);
    if (!spec || spec.status !== 'active') return;
    const today = todayVN();
    const from = spec.date_from > today ? spec.date_from : today;
    if (from > spec.date_to) {
      await this.finish(id, 'expired', true);
      return;
    }
    let scan: any;
    try {
      scan = await scanWithRetry(this.scanScript, { ...spec, date_from: from }, from);
    } catch (e) {
      await this.send(`⚠️ Theo dõi **${spec.title}**: quét lỗi — ${(e as Error).message.split('\n')[0]}. Mai mình thử lại.`, trackKeyboard(id));
      return;
    }
    // đọc lại phòng khi trạng thái đổi trong lúc quét
    const fresh = this.store.get(id);
    if (!fresh || fresh.status !== 'active') return;
    const snap = toSnapshot(scan, today);
    fresh.history = [...(fresh.history ?? []).filter((h) => h.day !== today), snap].slice(-MAX_HISTORY);
    this.store.save(fresh);
    this.store.saveLatest(id, scan);

    if (fresh.task_slug) {
      this.memory.touchTask(fresh.task_slug, today);
      if (snap.overall) {
        const o = snap.overall;
        this.memory.appendTaskNote(
          fresh.task_slug,
          `- [${scan.scanned_at}] Theo dõi tự động: rẻ nhất ${vnd(o.price)} — ${o.airline} ${o.dep} ngày ${o.date}`,
        );
      }
      await this.memory.commit(`theo dõi ${id} ${today}`).catch(() => {});
    }

    const head = baseline ? '📍 **Mốc giá ban đầu** — từ mai sẽ có cột so sánh.\n\n' : '';
    await this.send(head + dailyReport(fresh, scan), trackKeyboard(id));
  }

  /** Kết thúc theo dõi: ghi nhật ký, xoá task liên quan. `notify` = bot tự nhắn thông báo. */
  async finish(id: string, status: Exclude<TrackStatus, 'active'>, notify: boolean) {
    const spec = this.store.get(id);
    if (!spec || spec.ended_at) return spec;
    const today = todayVN();
    spec.status = status;
    spec.ended_at = today;
    this.store.save(spec);

    const hist = spec.history ?? [];
    const last = [...hist].reverse().find((h) => h.overall)?.overall;
    const lowest = hist.reduce<typeof last | null>((m, h) => (h.overall && (!m || h.overall.price < m.price) ? h.overall : m), null);
    const fmt = (f: typeof last) => (f ? `${vnd(f.price)} (${f.airline} ${f.dep} ${f.date})` : 'không có dữ liệu');
    const verb = { done: 'Chốt', stopped: 'Bỏ theo dõi', expired: 'Hết hạn, chưa mua' }[status];
    this.memory.appendJournal(
      `${today} · ${verb}: ${spec.title} — ${hist.length} lần quét; rẻ nhất lần cuối ${fmt(last)}; thấp nhất từng thấy ${fmt(lowest)}`,
    );
    if (spec.task_slug) this.memory.removeTask(spec.task_slug);
    await this.memory.commit(`kết thúc theo dõi ${id}: ${status}`).catch(() => {});

    if (notify) {
      const msg =
        status === 'expired'
          ? `⌛ Theo dõi **${spec.title}** đã hết hạn (các ngày bay đã qua) — đã dừng và ghi vào nhật ký là chưa mua.`
          : status === 'done'
            ? `✅ Đã chốt **${spec.title}** và dừng theo dõi.`
            : `🗑 Đã xoá theo dõi **${spec.title}**.`;
      await this.send(msg);
    }
    return spec;
  }

  full(id: string): string {
    const spec = this.store.get(id);
    return spec ? fullReport(spec, this.store.latest(id)) : 'Không tìm thấy theo dõi này.';
  }

  listActiveText(): string {
    const act = this.store.active();
    if (!act.length) return 'Không có vé nào đang theo dõi. Sau khi tìm vé, nhắn "theo dõi thêm đi" để bắt đầu.';
    return act
      .map((s) => {
        const h = s.history ?? [];
        const last = h[h.length - 1]?.overall;
        return `• ${s.title}\n   ${h.length} lần quét${last ? ` · rẻ nhất gần nhất ${vnd(last.price)} (${last.date} ${last.dep})` : ''}`;
      })
      .join('\n');
  }
}
