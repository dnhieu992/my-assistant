import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Theo dõi giá vé hằng ngày.
 * Claude (skill ve-may-bay) ghi file spec: ~/assistant-data/tracking/<id>.json
 * Bot tự chạy scan.mjs mỗi sáng (không gọi Claude), lưu lịch sử, so sánh và báo cáo.
 */

export type TrackStatus = 'active' | 'done' | 'stopped' | 'expired';

export interface Flight {
  date: string;
  weekday?: string;
  airline: string;
  operated_by?: string | null;
  dep: string;
  arr: string;
  price: number;
  promo_suspect?: boolean;
  below_median_pct?: number;
}

export interface DaySnap {
  min: number | null;
  /** personal: rẻ nhất mỗi khung giờ */
  windows?: { morning: number | null; afternoon: number | null; night: number | null };
  /** family: giá 3 vé quanh 10h/14h/18h */
  slots?: (number | null)[];
}

export interface Snapshot {
  day: string; // YYYY-MM-DD (giờ VN) của lần quét
  scanned_at: string;
  overall: Flight | null;
  by_date: Record<string, DaySnap>;
  failed: string[];
}

export interface TrackSpec {
  id: string;
  title: string;
  mode: 'personal' | 'family';
  from: string;
  to: string;
  date_from: string;
  date_to: string;
  adults?: number;
  children?: number;
  infants?: number;
  task_slug?: string;
  status: TrackStatus;
  created?: string;
  history?: Snapshot[];
  ended_at?: string;
}

const iso = /^\d{4}-\d{2}-\d{2}$/;

export function validateSpec(s: Partial<TrackSpec>): string | null {
  if (!s.id || !/^[a-z0-9][a-z0-9-]{0,60}$/.test(s.id)) return 'id không hợp lệ (chữ thường, số, gạch ngang)';
  if (s.mode !== 'personal' && s.mode !== 'family') return 'mode phải là personal hoặc family';
  if (!/^[A-Z]{3}$/.test(s.from ?? '') || !/^[A-Z]{3}$/.test(s.to ?? '')) return 'from/to phải là mã sân bay 3 chữ in hoa';
  if (!iso.test(s.date_from ?? '') || !iso.test(s.date_to ?? '')) return 'date_from/date_to phải dạng YYYY-MM-DD';
  if (s.date_from! > s.date_to!) return 'date_from phải ≤ date_to';
  return null;
}

export const todayVN = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Asia/Ho_Chi_Minh' });

export class TrackingStore {
  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  file(id: string) {
    return path.join(this.dir, `${id}.json`);
  }

  list(): TrackSpec[] {
    return fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('.latest.json'))
      .map((f) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')) as TrackSpec;
        } catch {
          return undefined;
        }
      })
      .filter((s): s is TrackSpec => Boolean(s?.id));
  }

  active(): TrackSpec[] {
    return this.list().filter((s) => s.status === 'active');
  }

  get(id: string): TrackSpec | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
    } catch {
      return undefined;
    }
  }

  save(spec: TrackSpec) {
    const tmp = `${this.file(spec.id)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(spec, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file(spec.id));
  }

  saveLatest(id: string, scan: unknown) {
    fs.writeFileSync(path.join(this.dir, `${id}.latest.json`), JSON.stringify(scan), { mode: 0o600 });
  }

  latest(id: string): any {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, `${id}.latest.json`), 'utf8'));
    } catch {
      return undefined;
    }
  }
}

/** Chạy scan.mjs cho spec (bỏ các ngày đã qua). Trả JSON kết quả. */
export function runScan(scanScript: string, spec: TrackSpec, dateFrom: string, extra: string[] = []): Promise<any> {
  const args = [
    scanScript,
    '--mode', spec.mode,
    '--from', spec.from,
    '--to', spec.to,
    '--date-from', dateFrom,
    '--date-to', spec.date_to,
    '--adults', String(spec.adults ?? (spec.mode === 'family' ? 2 : 1)),
    '--children', String(spec.children ?? 0),
    '--infants', String(spec.infants ?? 0),
    ...extra,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { cwd: path.dirname(scanScript), timeout: 9 * 60_000, maxBuffer: 50 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && !stdout) return reject(new Error(`${err.message}\n${String(stderr).slice(-500)}`));
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(new Error(`scan trả JSON lỗi: ${(e as Error).message}\n${String(stderr).slice(-500)}`));
        }
      },
    );
  });
}

/** Quét, tự quét lại các ngày lỗi một lần, gộp kết quả. */
export async function scanWithRetry(scanScript: string, spec: TrackSpec, dateFrom: string): Promise<any> {
  const first = await runScan(scanScript, spec, dateFrom);
  const failed: string[] = (first.failed_dates ?? []).map((d: any) => d.date);
  // Script đã tự quét lại 2 vòng; chỉ thử thêm 1 lần nữa (sau khi nghỉ) khi còn ít ngày lỗi.
  if (!failed.length || first.blocked_by_google || failed.length > 5) return first;
  await new Promise((r) => setTimeout(r, 30_000));
  try {
    const retry = await runScan(scanScript, spec, dateFrom, ['--dates', failed.join(',')]);
    return mergeScans(first, retry);
  } catch {
    return first;
  }
}

/** Gộp lần quét lại (chỉ các ngày lỗi) vào lần quét chính. */
export function mergeScans(a: any, b: any): any {
  const fixed = new Set<string>((b.daily ?? []).filter((d: any) => !d.error).map((d: any) => d.date));
  const out = { ...a };
  out.daily = (a.daily ?? []).map((d: any) => (fixed.has(d.date) ? (b.daily ?? []).find((x: any) => x.date === d.date) : d));
  out.failed_dates = (a.failed_dates ?? []).filter((d: any) => !fixed.has(d.date));
  out.total_flights = (a.total_flights ?? 0) + (b.total_flights ?? 0);
  if (a.query?.mode !== 'family') {
    // gộp top theo khung giờ
    out.groups = (a.groups ?? []).map((g: any, i: number) => ({
      ...g,
      flights: [...g.flights, ...((b.groups ?? [])[i]?.flights ?? [])].sort((x: any, y: any) => x.price - y.price).slice(0, 3),
    }));
    const cands = [a.cheapest_overall, b.cheapest_overall].filter(Boolean);
    out.cheapest_overall = cands.sort((x: any, y: any) => x.price - y.price)[0] ?? null;
  }
  return out;
}

/** Rút gọn kết quả quét thành snapshot để lưu lịch sử. */
export function toSnapshot(scan: any, day: string): Snapshot {
  const by_date: Record<string, DaySnap> = {};
  let overall: Flight | null = null;
  for (const d of scan.daily ?? []) {
    if (d.error) continue;
    if (scan.query?.mode === 'family') {
      const slots = (d.slots ?? []).map((s: any) => s.flight?.price ?? null);
      const prices = slots.filter((p: number | null): p is number => p != null);
      by_date[d.date] = { min: prices.length ? Math.min(...prices) : null, slots };
      for (const s of d.slots ?? []) if (s.flight && (!overall || s.flight.price < overall.price)) overall = s.flight;
    } else {
      by_date[d.date] = {
        min: d.cheapest ?? null,
        windows: { morning: d.morning?.price ?? null, afternoon: d.afternoon?.price ?? null, night: d.night?.price ?? null },
      };
    }
  }
  if (scan.query?.mode !== 'family') overall = scan.cheapest_overall ?? null;
  // quét 1 ngày: không có daily → dựng từ groups
  if (!scan.daily && scan.query?.date_from) {
    const w = (i: number) => scan.groups?.[i]?.flights?.[0]?.price ?? null;
    by_date[scan.query.date_from] = {
      min: scan.cheapest_overall?.price ?? null,
      windows: { morning: w(0), afternoon: w(1), night: w(2) },
    };
  }
  return {
    day,
    scanned_at: scan.scanned_at,
    overall,
    by_date,
    failed: [...(scan.failed_dates ?? []).map((d: any) => d.date), ...(scan.skipped_dates ?? [])],
  };
}

// ---------- định dạng ----------
const WD = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const dm = (d: string) => `${WD[new Date(`${d}T00:00:00Z`).getUTCDay()]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
export const vnd = (n: number) => `${n.toLocaleString('vi-VN')}đ`;
const tr = (n: number | null | undefined) => (n == null ? '–' : `${(n / 1e6).toFixed(2).replace(/\.?0+$/, '')}tr`);
function delta(now: number | null | undefined, prev: number | null | undefined): string {
  if (now == null || prev == null) return now == null ? '–' : 'mới';
  const d = now - prev;
  if (Math.abs(d) < 1000) return '=';
  return `${d < 0 ? '↓' : '↑'}${tr(Math.abs(d))}`;
}

function trend(history: Snapshot[]): string {
  const xs = history
    .slice(-4)
    .map((h) => h.overall?.price)
    .filter((p): p is number => p != null);
  if (xs.length < 2) return '';
  const first = xs[0];
  const last = xs[xs.length - 1];
  const pct = (last - first) / first;
  const word = pct <= -0.02 ? 'đang giảm 📉' : pct >= 0.02 ? 'đang tăng 📈' : 'đi ngang ➡️';
  return `Xu hướng ${xs.length} lần quét gần nhất: ${word} (${xs.map(tr).join(' → ')})`;
}

const paxLabel = (s: TrackSpec) => {
  const parts = [`${s.adults ?? (s.mode === 'family' ? 2 : 1)} người lớn`];
  if (s.children) parts.push(`${s.children} trẻ em`);
  if (s.infants) parts.push(`${s.infants} em bé`);
  return parts.join(' + ');
};

/** Báo cáo hằng ngày: so sánh snapshot mới nhất với lần trước và mức thấp nhất từng thấy. */
export function dailyReport(spec: TrackSpec, scan: any): string {
  const hist = spec.history ?? [];
  const cur = hist[hist.length - 1];
  const prev = hist.length > 1 ? hist[hist.length - 2] : undefined;
  const lowest = hist.reduce<Flight | null>(
    (m, h) => (h.overall && (!m || h.overall.price < m.price) ? h.overall : m),
    null,
  );
  const lines: string[] = [];
  lines.push(`👀 **Theo dõi: ${spec.title}**`);
  lines.push(
    `${spec.from} → ${spec.to} · ${dm(spec.date_from)} – ${dm(spec.date_to)} · ${paxLabel(spec)}${spec.mode === 'family' ? ' · chỉ Vietnam Airlines 10–18h' : ''}`,
  );
  lines.push(`Lần quét thứ ${hist.length} · ${cur?.scanned_at ?? ''}`);
  lines.push('');
  if (!cur?.overall) {
    lines.push('⚠️ Hôm nay không lấy được giá nào.');
  } else {
    const o = cur.overall;
    lines.push(`💰 **Rẻ nhất hôm nay: ${vnd(o.price)}** — ${o.airline} ${o.dep} ${dm(o.date)}${o.operated_by ? ` (${o.operated_by} khai thác)` : ''}`);
    if (prev?.overall) {
      const d = o.price - prev.overall.price;
      const pct = Math.round((d / prev.overall.price) * 100);
      lines.push(
        `   So với lần trước: ${Math.abs(d) < 1000 ? 'không đổi' : `${d < 0 ? '↓' : '↑'} ${vnd(Math.abs(d))} (${pct > 0 ? '+' : ''}${pct}%)`}`,
      );
    }
    if (lowest) {
      const isLowest = lowest.price >= o.price;
      lines.push(`   Thấp nhất từng thấy: ${vnd(lowest.price)}${isLowest ? ' — chính là hôm nay 🔥' : ` (${lowest.airline} ${lowest.dep} ${dm(lowest.date)})`}`);
    }
    const t = trend(hist);
    if (t) lines.push(t);
  }

  const dates = Object.keys(cur?.by_date ?? {}).sort();
  if (dates.length > 1 || spec.mode === 'family') {
    const minDay = dates.reduce<string | null>((m, d) => {
      const v = cur!.by_date[d].min;
      return v != null && (m == null || v < (cur!.by_date[m].min ?? Infinity)) ? d : m;
    }, null);
    lines.push('');
    if (spec.mode === 'family') {
      lines.push('| Ngày bay | ~10h | ~14h | ~18h | Δ |');
      lines.push('|---|---|---|---|---|');
      for (const d of dates) {
        const s = cur!.by_date[d];
        const sl = s.slots ?? [];
        lines.push(`| ${dm(d)}${d === minDay ? ' ⭐' : ''} | ${tr(sl[0])} | ${tr(sl[1])} | ${tr(sl[2])} | ${delta(s.min, prev?.by_date[d]?.min)} |`);
      }
    } else {
      lines.push('| Ngày bay | Sáng | Chiều | Đêm | Δ |');
      lines.push('|---|---|---|---|---|');
      for (const d of dates) {
        const s = cur!.by_date[d];
        const w = s.windows!;
        lines.push(`| ${dm(d)}${d === minDay ? ' ⭐' : ''} | ${tr(w.morning)} | ${tr(w.afternoon)} | ${tr(w.night)} | ${delta(s.min, prev?.by_date[d]?.min)} |`);
      }
    }
  }

  // giảm mạnh so với lần trước (≥ 5%)
  if (prev) {
    const drops = dates
      .map((d) => ({ d, now: cur!.by_date[d].min, before: prev.by_date[d]?.min }))
      .filter((x) => x.now != null && x.before != null && x.now! <= x.before! * 0.95)
      .map((x) => `${dm(x.d)} ${tr(x.before)} → ${tr(x.now)} (−${Math.round((1 - x.now! / x.before!) * 100)}%)`);
    if (drops.length) {
      lines.push('');
      lines.push(`🔥 Giảm mạnh: ${drops.join(' · ')}`);
    }
  }
  const promos = (scan?.groups ?? [])
    .flatMap((g: any) => g.flights ?? [])
    .concat((scan?.daily ?? []).flatMap((d: any) => (d.slots ?? []).map((s: any) => s.flight).filter(Boolean)))
    .filter((f: any) => f?.promo_suspect);
  if (promos.length) {
    const uniq = new Map<string, any>();
    for (const f of promos) uniq.set(`${f.date}${f.dep}${f.airline}`, f);
    lines.push(
      `🏷 Nghi giá khuyến mãi: ${[...uniq.values()].slice(0, 4).map((f) => `${dm(f.date)} ${f.dep} ${f.airline} ${tr(f.price)} (−${f.below_median_pct}%)`).join(' · ')}`,
    );
  }
  if (cur?.failed.length) lines.push(`⚠️ Chưa quét được: ${cur.failed.map(dm).join(', ')}`);
  if (scan?.blocked_by_google) lines.push(`⚠️ ${scan.blocked_by_google}`);
  const bestUrl = cur?.overall ? scan?.urls_by_date?.[cur.overall.date] : scan?.url;
  if (bestUrl) lines.push(`\n🔗 [Mở ngày rẻ nhất trên Google Flights](${bestUrl})`);
  lines.push('\n_Giá theo Google Flights, xác nhận lại trên trang hãng khi đặt._');
  return lines.join('\n');
}

/** Báo cáo đầy đủ (nút 📊): top 3 mỗi khung giờ / chi tiết 3 ngày rẻ nhất, từ lần quét gần nhất. */
export function fullReport(spec: TrackSpec, scan: any): string {
  if (!scan) return 'Chưa có dữ liệu quét.';
  const lines = [`📊 **${spec.title}** — chi tiết lần quét ${scan.scanned_at}`, ''];
  if (spec.mode === 'family') {
    const days = (scan.top3_days ?? []).length ? scan.top3_days : (scan.daily ?? []).map((d: any) => d.date).slice(0, 3);
    for (const date of days) {
      const d = (scan.daily ?? []).find((x: any) => x.date === date);
      if (!d) continue;
      lines.push(`**${dm(date)}**`);
      for (const s of d.slots ?? []) {
        lines.push(s.flight ? `• ${s.label}: ${s.flight.dep}→${s.flight.arr} — ${vnd(s.flight.price)}${s.flight.promo_suspect ? ' 🔥' : ''}` : `• ${s.label}: không có chuyến`);
      }
      if (d.url) lines.push(`🔗 [Đặt ngày này](${d.url})`);
      lines.push('');
    }
  } else {
    for (const g of scan.groups ?? []) {
      lines.push(`**${g.label}**`);
      if (!g.flights.length) lines.push('• không có chuyến');
      for (const f of g.flights) {
        const url = scan.urls_by_date?.[f.date];
        lines.push(`• ${dm(f.date)} ${f.dep}→${f.arr} ${f.airline} — ${vnd(f.price)}${f.promo_suspect ? ` 🔥−${f.below_median_pct}%` : ''}${url ? ` · [đặt](${url})` : ''}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}
