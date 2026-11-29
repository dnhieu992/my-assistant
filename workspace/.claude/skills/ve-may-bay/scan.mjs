#!/usr/bin/env node
/**
 * Quét giá vé một chiều, bay thẳng, từ Google Flights (trang hãng chặn bot bằng Cloudflare).
 * Dựa trên cách làm của /root/tet-flights/scraper.js.
 *
 *   node scan.mjs --mode personal --from HAN --to SGN --date 2026-12-20
 *   node scan.mjs --mode personal --from HAN --to SGN --date-from 2026-12-18 --date-to 2026-12-24
 *   node scan.mjs --mode family   --from HAN --to SGN --date-from ... --date-to ... --adults 2 --children 1 --infants 0
 *   node scan.mjs ... --dates 2026-12-21,2026-12-24      (chỉ quét lại các ngày bị lỗi)
 *   node scan.mjs ... --sellers 3                         (THỬ NGHIỆM: so giá theo nơi bán cho 3 chuyến rẻ nhất; mặc định 0 = tắt)
 *
 * stdout: JSON kết quả. stderr: tiến độ từng ngày.
 */
import { chromium } from 'playwright';

const MAX_DAYS = 31;
const PROMO_RATIO = 0.75; // rẻ hơn ≥ 25% so với giá trung vị → nghi là giá khuyến mãi
// 1 tab tuần tự: quét dồn dập 2 tab làm Google trả kết quả chậm → nhiều ngày lỗi (sự cố 29/11).
const CONCURRENCY = Number(process.env.SCAN_CONCURRENCY ?? 1);
const ATTEMPT_TIMEOUT_MS = 35_000; // tối đa cho 1 lần tải 1 ngày
const RETRY_PASSES = 2; // số vòng quét lại các ngày lỗi (dồn về cuối, có nghỉ giữa các vòng)
// Tổng thời gian quét tối đa: 6 phút — chừa chỗ cho Claude trình bày trong giới hạn 1 lượt chat.
const BUDGET_MS = Number(process.env.SCAN_BUDGET_SEC ?? 360) * 1000;

// ---------- tham số ----------
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const mode = opt('mode', 'personal');
const from = String(opt('from', '')).toUpperCase();
const to = String(opt('to', '')).toUpperCase();
const dateFrom = opt('date-from', opt('date', String(opt('dates', '')).split(',')[0]));
const dateTo = opt('date-to', opt('dates') ? String(opt('dates')).split(',').sort().pop() : dateFrom);
const adults = Number(opt('adults', mode === 'family' ? 2 : 1));
const children = Number(opt('children', 0)); // 2–11 tuổi
const infants = Number(opt('infants', 0)); // dưới 2 tuổi, ngồi lòng
const perWindow = Number(opt('top', 3));
// So giá theo nơi bán: ĐANG THỬ NGHIỆM, mặc định TẮT (chưa kiểm chứng được — Google giới hạn VPS khi test 29/11).
const sellersN = Number(opt('sellers', 0)); // số chuyến rẻ nhất cần so giá theo nơi bán (0 = tắt)

const isoRe = /^\d{4}-\d{2}-\d{2}$/;
if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || !isoRe.test(dateFrom) || !isoRe.test(dateTo)) {
  console.error(
    'Dùng: --from HAN --to SGN (--date YYYY-MM-DD | --date-from YYYY-MM-DD --date-to YYYY-MM-DD) [--mode personal|family] [--adults N --children N --infants N]',
  );
  process.exit(2);
}

function dateRange(a, b) {
  const out = [];
  const d = new Date(`${a}T00:00:00Z`);
  const end = new Date(`${b}T00:00:00Z`);
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}
// --dates 2026-12-21,2026-12-24 : chỉ quét các ngày cụ thể (dùng để quét lại ngày bị lỗi)
const dates = opt('dates') ? [...new Set(String(opt('dates')).split(',').map((d) => d.trim()).filter(Boolean))].sort() : dateRange(dateFrom, dateTo);
if (dates.some((d) => !isoRe.test(d))) {
  console.error('--dates phải dạng YYYY-MM-DD,YYYY-MM-DD');
  process.exit(2);
}
if (!dates.length) {
  console.error('date-from phải ≤ date-to');
  process.exit(2);
}
if (dates.length > MAX_DAYS) {
  console.error(`Khoảng ${dates.length} ngày vượt quá tối đa ${MAX_DAYS} ngày — hãy chia nhỏ.`);
  process.exit(3);
}
const WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const weekday = (iso) => WEEKDAY[new Date(`${iso}T00:00:00Z`).getUTCDay()];

// ---------- mã hoá tham số tfs (protobuf) của Google Flights ----------
function varint(n) {
  const out = [];
  while (n > 0x7f) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return out;
}
const tag = (f, w) => varint((f << 3) | w);
const lenField = (f, bytes) => [...tag(f, 2), ...varint(bytes.length), ...bytes];
const intField = (f, n) => [...tag(f, 0), ...varint(n)];
const str = (s) => [...Buffer.from(s, 'utf8')];

function searchUrl(date) {
  const airport = (code) => lenField(2, str(code));
  const leg = [...lenField(2, str(date)), ...intField(5, 0), ...lenField(13, airport(from)), ...lenField(14, airport(to))];
  // Hành khách: 1 = người lớn, 2 = trẻ em, 4 = em bé ngồi lòng (packed repeated)
  const pax = [...Array(adults).fill(1), ...Array(children).fill(2), ...Array(infants).fill(4)];
  const bytes = [...lenField(3, leg), ...lenField(8, pax), ...intField(9, 1) /* phổ thông */, ...intField(19, 2) /* một chiều */];
  const tfs = Buffer.from(bytes).toString('base64');
  return `https://www.google.com/travel/flights/search?tfs=${encodeURIComponent(tfs)}&hl=vi&gl=VN&curr=VND`;
}

// ---------- đọc aria-label từng chuyến ----------
function parseLabel(label) {
  const price = label.match(/Từ ([\d.]+) đồng/);
  const airline = label.match(/Chuyến bay thẳng của (.+?)\./);
  const times = [...label.matchAll(/lúc (\d{1,2}:\d{2})/g)].map((m) => m[1].padStart(5, '0'));
  if (!price || !airline || times.length < 2) return null;
  const op = label.match(/Do (.+?) khai thác/);
  return {
    airline: airline[1].trim(),
    operated_by: op ? op[1].trim() : null,
    dep: times[0],
    arr: times[1],
    price: Number(price[1].replace(/\./g, '')),
  };
}

class BlockedError extends Error {}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`quá ${ms / 1000}s: ${what}`)), ms))),
  ]).finally(() => clearTimeout(t));
}

/** Một lần thử cho một ngày (tab mới mỗi lần). Thử lại do các vòng quét lại đảm nhận. */
async function scrapeDate(ctx, url, attempt) {
  const page = await ctx.newPage();
  try {
    return await withTimeout(loadFlights(page, url, attempt), ATTEMPT_TIMEOUT_MS, 'tải trang');
  } finally {
    await withTimeout(page.close(), 5000, 'đóng tab').catch(() => {});
  }
}

async function loadFlights(page, url, attempt) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (/\/sorry\//.test(page.url()) || /unusual traffic|lưu lượng truy cập bất thường/i.test(await page.content())) {
    throw new BlockedError('Google tạm chặn (captcha "unusual traffic") — thử lại sau 15–30 phút');
  }
  // Chờ danh sách chuyến xuất hiện. KHÔNG dừng sớm theo chữ "Không tìm thấy" — chữ đó có thể
  // xuất hiện tạm lúc trang đang tải (gây ra ngày 0 chuyến giả).
  const appeared = await page
    .waitForSelector('li [aria-label*="đồng Việt Nam"]', { timeout: 25000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) {
    const noFlights = await page.evaluate(() => /Không có chuyến bay/.test(document.body.innerText));
    if (noFlights && attempt >= 2) return []; // đã thử lại mà vẫn báo không có chuyến → tin là thật
    throw new Error(noFlights ? 'báo không có chuyến — thử lại cho chắc' : 'trang không có danh sách chuyến (có thể bị chặn/tải lỗi)');
  }
  // Kết quả đổ về dần ("Đang lấy kết quả…") — chờ dòng đó biến mất (tối đa 8s) thay vì chờ networkidle.
  await page
    .waitForFunction(() => !/Đang lấy kết quả|Đang tải kết quả/.test(document.body.innerText), null, { timeout: 8000, polling: 500 })
    .catch(() => {});
  const more = page.locator('button:has-text("chuyến bay khác"), button:has-text("Hiện thêm")');
  if (await more.count()) {
    await more.first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(2000);
  }
  const read = () =>
    page.$$eval('li', (ls) =>
      ls
        .map((l) => l.querySelector('[aria-label]')?.getAttribute('aria-label') || '')
        .filter((t) => t.includes('đồng Việt Nam')),
    );
  let labels = await read();
  if (!labels.length) {
    // danh sách có thể đang được vẽ lại (sau khi bấm "Hiện thêm") → chờ rồi đọc lại
    await page.waitForSelector('li [aria-label*="đồng Việt Nam"]', { timeout: 8000 }).catch(() => {});
    labels = await read();
  }
  if (!labels.length) throw new Error('danh sách chuyến rỗng sau khi tải');
  return labels;
}

function dedupe(flights) {
  const best = new Map();
  for (const f of flights) {
    const k = `${f.date}|${f.airline}|${f.dep}|${f.arr}`;
    if (!best.has(k) || best.get(k).price > f.price) best.set(k, f);
  }
  return [...best.values()];
}

// ---------- quét (tuần tự + các vòng quét lại ngày lỗi, có ngân sách thời gian) ----------
const startedAt = Date.now();
const all = [];
const days = []; // { date, weekday, url, count, error?, skipped? }
let blocked = null;
const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    bypassCSP: true, // Google đôi khi trả CSP chặn waitForFunction
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  const result = new Map(); // date -> { count, error?, skipped? }
  let done = 0;
  const scanOne = async (date, attempt) => {
    const tagTxt = () => (attempt > 1 ? `quét lại ${attempt - 1}` : `${++done}/${dates.length}`);
    try {
      const labels = await scrapeDate(ctx, searchUrl(date), attempt);
      const flights = dedupe(labels.map(parseLabel).filter(Boolean).map((f) => ({ ...f, date, weekday: weekday(date) })));
      all.push(...flights);
      result.set(date, { count: flights.length });
      console.error(`[${tagTxt()}] ${date}: ${flights.length} chuyến`);
    } catch (e) {
      if (e instanceof BlockedError) blocked = e.message;
      const msg = String(e.message).split('\n')[0];
      result.set(date, { count: 0, error: msg });
      console.error(`[${tagTxt()}] ${date}: LỖI ${msg}`);
    }
  };
  const runPass = async (list, attempt) => {
    const queue = [...list];
    const worker = async () => {
      while (queue.length) {
        const date = queue.shift();
        if (blocked || Date.now() - startedAt > BUDGET_MS) {
          if (!result.has(date) || result.get(date).error) {
            result.set(date, { count: 0, skipped: true, error: blocked ? 'bỏ qua vì Google đang chặn' : 'hết ngân sách thời gian' });
          }
          continue;
        }
        await scanOne(date, attempt);
        await new Promise((r) => setTimeout(r, 500 + Math.random() * 700));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  };
  await runPass(dates, 1);
  for (let pass = 1; pass <= RETRY_PASSES; pass++) {
    const failed = dates.filter((d) => result.get(d)?.error && !result.get(d)?.skipped);
    if (!failed.length || blocked || Date.now() - startedAt > BUDGET_MS) break;
    console.error(`… quét lại ${failed.length} ngày lỗi (vòng ${pass}) sau ${4 * pass}s nghỉ`);
    await new Promise((r) => setTimeout(r, 4000 * pass));
    await runPass(failed, pass + 1);
  }
  for (const date of dates) {
    const r = result.get(date) ?? { count: 0, skipped: true, error: 'hết ngân sách thời gian' };
    days.push({ date, weekday: weekday(date), url: searchUrl(date), ...r });
  }
} finally {
  await withTimeout(browser.close(), 10000, 'đóng trình duyệt').catch(() => {});
}

// ---------- đánh dấu giá rẻ bất thường ----------
function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}
function markPromo(flights) {
  const med = median(flights.map((f) => f.price));
  for (const f of flights) {
    if (med && f.price <= med * PROMO_RATIO) {
      f.promo_suspect = true;
      f.below_median_pct = Math.round((1 - f.price / med) * 100);
    }
  }
  return med;
}

// ---------- chọn lọc ----------
const inRange = (t, a, b) => t >= a && t < b;
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const byPrice = (a, b) => a.price - b.price;

const WINDOWS = [
  { key: 'morning', label: 'Sáng 07:00–12:00', test: (t) => inRange(t, '07:00', '12:00') },
  { key: 'afternoon', label: 'Chiều tối 12:00–22:00', test: (t) => inRange(t, '12:00', '22:00') },
  { key: 'night', label: 'Đêm 22:00–07:00', test: (t) => t >= '22:00' || t < '07:00' },
];

function personal() {
  const med = markPromo(all);
  const groups = WINDOWS.map((w) => ({
    label: w.label,
    flights: all.filter((f) => w.test(f.dep)).sort(byPrice).slice(0, perWindow),
  }));
  const out = { price_stats: { median: med, min: all.length ? Math.min(...all.map((f) => f.price)) : null }, groups };
  out.cheapest_overall = [...all].sort(byPrice)[0] ?? null;
  if (dates.length > 1) {
    out.daily = days.map((d) => {
      const fl = all.filter((f) => f.date === d.date);
      const row = { date: d.date, weekday: d.weekday, error: d.error };
      for (const w of WINDOWS) row[w.key] = fl.filter((f) => w.test(f.dep)).sort(byPrice)[0] ?? null;
      row.cheapest = fl.sort(byPrice)[0]?.price ?? null;
      return row;
    });
    const valid = out.daily.filter((r) => r.cheapest != null);
    out.cheapest_day = valid.sort((a, b) => a.cheapest - b.cheapest)[0]?.date ?? null;
  }
  return out;
}

function pickFamily(flights) {
  const vna = flights.filter((f) => f.airline === 'Vietnam Airlines' && f.dep >= '10:00' && f.dep <= '18:00');
  const buckets = [
    { label: 'Quanh 10h', a: '10:00', b: '12:00' },
    { label: 'Quanh 14h', a: '12:00', b: '16:00' },
    { label: 'Quanh 18h', a: '16:00', b: '18:01' },
  ];
  const chosen = [];
  const slots = buckets.map((bk) => {
    const pick = vna.filter((f) => inRange(f.dep, bk.a, bk.b)).sort(byPrice)[0] ?? null;
    if (pick) chosen.push(pick);
    return { label: bk.label, flight: pick };
  });
  for (const s of slots) {
    if (s.flight) continue;
    const alt = vna
      .filter((f) => !chosen.includes(f) && chosen.every((c) => Math.abs(toMin(c.dep) - toMin(f.dep)) >= 180))
      .sort(byPrice)[0];
    if (alt) {
      chosen.push(alt);
      s.flight = alt;
      s.label += ' (trống — thay bằng chuyến cách ≥3h)';
    }
  }
  return { slots, vnaCount: vna.length };
}

function family() {
  const vnaAll = all.filter((f) => f.airline === 'Vietnam Airlines' && f.dep >= '10:00' && f.dep <= '18:00');
  const med = markPromo(vnaAll);
  const daily = days.map((d) => {
    const { slots, vnaCount } = pickFamily(all.filter((f) => f.date === d.date));
    const prices = slots.map((s) => s.flight?.price).filter((p) => p != null);
    return {
      date: d.date,
      weekday: d.weekday,
      url: d.url,
      error: d.error,
      vna_flights_10_18: vnaCount,
      slots,
      cheapest: prices.length ? Math.min(...prices) : null,
    };
  });
  const out = { price_stats: { median: med }, daily };
  if (dates.length > 1) {
    out.top3_days = daily
      .filter((r) => r.cheapest != null)
      .sort((a, b) => a.cheapest - b.cheapest)
      .slice(0, 3)
      .map((r) => r.date);
  }
  return out;
}

const result = {
  query: {
    mode,
    from,
    to,
    date_from: dateFrom,
    date_to: dateTo,
    days: dates.length,
    adults,
    children,
    infants,
    nonstop_only: true,
    cabin: 'Phổ thông',
    one_way: true,
  },
  scanned_at: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false }),
  source: 'Google Flights (giá tổng cho tất cả hành khách)',
  url: days[0]?.url,
  urls_by_date: Object.fromEntries(days.map((d) => [d.date, d.url])),
  total_flights: all.length,
  airlines: [...new Set(all.map((f) => f.airline))],
  failed_dates: days.filter((d) => d.error && !d.skipped).map((d) => ({ date: d.date, error: d.error })),
  skipped_dates: days.filter((d) => d.skipped).map((d) => d.date),
  incomplete: days.some((d) => d.error || d.skipped),
  blocked_by_google: blocked,
  elapsed_sec: Math.round((Date.now() - startedAt) / 1000),
  ...(mode === 'family' ? family() : personal()),
  note: `promo_suspect = rẻ hơn ≥ ${Math.round((1 - PROMO_RATIO) * 100)}% so với giá trung vị của các chuyến đã quét (có thể là giá khuyến mãi). Giá xác nhận lại trên trang hãng khi đặt.`,
};
// ---------- so giá theo nơi bán (trang "Tùy chọn đặt vé" của Google Flights) ----------
const SELLER_TIMEOUT_MS = 40_000;
const SELLERS_BUDGET_MS = BUDGET_MS + 90_000; // tối đa ~90s thêm cho phần này

function pickForSellers() {
  if (mode === 'family') {
    const day = (result.daily ?? []).filter((d) => d.cheapest != null).sort((a, b) => a.cheapest - b.cheapest)[0];
    return (day?.slots ?? []).map((sl) => sl.flight).filter(Boolean).slice(0, sellersN);
  }
  return [...all].sort((a, b) => a.price - b.price).slice(0, sellersN);
}

/** Đọc danh sách nơi bán từ chữ trên trang đặt vé. */
function parseSellers(text) {
  const out = [];
  const re = /(?:Đặt vé với|Đặt với|Book with)\s+([^\n]+?)\s*\n([\s\S]{0,160}?)(\d{1,3}(?:\.\d{3})+)\s*(?:₫|đ)/g;
  let m;
  while ((m = re.exec(text))) {
    const seller = m[1].trim();
    const price = Number(m[3].replace(/\./g, ''));
    if (!out.some((o) => o.seller === seller)) out.push({ seller, price, official: /hãng hàng không|airline/i.test(m[2]) });
  }
  return out;
}

async function sellersFor(ctx, f) {
  const page = await ctx.newPage();
  try {
    return await withTimeout(
      (async () => {
        await page.goto(searchUrl(f.date), { waitUntil: 'domcontentloaded', timeout: 25000 });
        if (/\/sorry\//.test(page.url())) throw new BlockedError('Google tạm chặn');
        await page.waitForSelector('li [aria-label*="đồng Việt Nam"]', { timeout: 20000 });
        // giống bước quét chính: chờ kết quả đổ về xong rồi mới mở rộng "Các chuyến bay khác"
        await page
          .waitForFunction(() => !/Đang lấy kết quả|Đang tải kết quả/.test(document.body.innerText), null, { timeout: 8000, polling: 500 })
          .catch(() => {});
        const more = page.locator('button:has-text("chuyến bay khác"), button:has-text("Hiện thêm")');
        if (await more.count()) {
          await more.first().click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(2000);
        }
        const airlineRe = f.airline.replace(/\s+/g, '\\s*');
        const depRe = `lúc\\s0?${f.dep.replace(/^0/, '')}\\b`;
        // Chuyến có thể nằm trong "Các chuyến bay khác" — chờ tới khi nó xuất hiện sau khi mở rộng.
        const handle = await page
          .waitForFunction(
            ([air, dep]) =>
              [...document.querySelectorAll('li [aria-label]')].find((e) => {
                const l = e.getAttribute('aria-label') || '';
                return new RegExp(air).test(l) && new RegExp(dep).test(l) && /đồng/.test(l);
              }) || false,
            [airlineRe, depRe],
            { timeout: 10000, polling: 500 },
          )
          .catch(() => null);
        const el = handle?.asElement() ?? null;
        if (!el) throw new Error('không thấy chuyến trên trang');
        await el.click({ timeout: 5000 });
        await page.waitForFunction(() => /Đặt vé với|Đặt với|Book with/.test(document.body.innerText), null, { timeout: 15000, polling: 500 });
        await page
          .waitForFunction(() => !/Đang tải|Đang lấy/.test(document.body.innerText), null, { timeout: 6000, polling: 500 })
          .catch(() => {});
        const sellers = parseSellers(await page.evaluate(() => document.body.innerText));
        if (!sellers.length) throw new Error('không đọc được danh sách nơi bán');
        return { sellers, booking_url: page.url() };
      })(),
      SELLER_TIMEOUT_MS,
      'so giá nơi bán',
    );
  } finally {
    await withTimeout(page.close(), 5000, 'đóng tab').catch(() => {});
  }
}

if (sellersN > 0 && !blocked && all.length) {
  const picks = pickForSellers();
  const out = [];
  const b2 = await chromium.launch({ headless: true });
  try {
    const ctx = await b2.newContext({
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      bypassCSP: true,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    for (const f of picks) {
      if (Date.now() - startedAt > SELLERS_BUDGET_MS) {
        out.push({ flight: f, error: 'hết thời gian' });
        continue;
      }
      try {
        let got;
        for (let attempt = 1; attempt <= 2 && !got; attempt++) {
          try {
            got = await sellersFor(ctx, f);
          } catch (e) {
            if (e instanceof BlockedError || attempt === 2 || Date.now() - startedAt > SELLERS_BUDGET_MS) throw e;
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
        const { sellers, booking_url } = got;
        const official = sellers.find((x) => x.official) ?? sellers.find((x) => new RegExp(f.airline.split(' ')[0], 'i').test(x.seller));
        const cheapest = [...sellers].sort((a, b) => a.price - b.price)[0];
        out.push({
          flight: f,
          sellers: sellers.sort((a, b) => a.price - b.price),
          official_price: official?.price ?? null,
          cheapest_seller: cheapest,
          saving_vs_official: official && cheapest && cheapest.price < official.price ? official.price - cheapest.price : 0,
          booking_url,
        });
        console.error(`[nơi bán] ${f.date} ${f.dep} ${f.airline}: ${sellers.length} nơi`);
      } catch (e) {
        out.push({ flight: f, error: String(e.message).split('\n')[0] });
        console.error(`[nơi bán] ${f.date} ${f.dep}: LỖI ${String(e.message).split('\n')[0]}`);
        if (e instanceof BlockedError) break;
      }
      await new Promise((r) => setTimeout(r, 800 + Math.random() * 800));
    }
  } finally {
    await withTimeout(b2.close(), 10000, 'đóng trình duyệt').catch(() => {});
  }
  result.sellers = out;
  result.elapsed_sec = Math.round((Date.now() - startedAt) / 1000);
}

console.log(JSON.stringify(result, null, 2));
