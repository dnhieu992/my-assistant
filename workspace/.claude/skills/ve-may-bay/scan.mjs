#!/usr/bin/env node
/**
 * Quét giá vé một chiều, bay thẳng, từ Google Flights (trang hãng chặn bot bằng Cloudflare).
 * Dựa trên cách làm của /root/tet-flights/scraper.js.
 *
 *   node scan.mjs --mode personal --from HAN --to SGN --date 2026-12-20
 *   node scan.mjs --mode family   --from HAN --to SGN --date 2026-12-20 --adults 2 --children 1 --infants 0
 *
 * In ra JSON: { query, url, total_flights, groups: [{ label, flights: [...] }], note }
 */
import { chromium } from 'playwright';

// ---------- tham số ----------
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const mode = opt('mode', 'personal');
const from = String(opt('from', '')).toUpperCase();
const to = String(opt('to', '')).toUpperCase();
const date = opt('date', '');
const adults = Number(opt('adults', mode === 'family' ? 2 : 1));
const children = Number(opt('children', 0)); // 2–11 tuổi
const infants = Number(opt('infants', 0)); // dưới 2 tuổi, ngồi lòng
const perWindow = Number(opt('top', 3));

if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
  console.error('Dùng: --from HAN --to SGN --date YYYY-MM-DD [--mode personal|family] [--adults N --children N --infants N]');
  process.exit(2);
}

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

function buildTfs() {
  const airport = (code) => lenField(2, str(code));
  const leg = [...lenField(2, str(date)), ...intField(5, 0), ...lenField(13, airport(from)), ...lenField(14, airport(to))];
  // Hành khách: 1 = người lớn, 2 = trẻ em, 4 = em bé ngồi lòng (packed repeated)
  const pax = [...Array(adults).fill(1), ...Array(children).fill(2), ...Array(infants).fill(4)];
  const bytes = [...lenField(3, leg), ...lenField(8, pax), ...intField(9, 1) /* phổ thông */, ...intField(19, 2) /* một chiều */];
  return Buffer.from(bytes).toString('base64');
}
const url = `https://www.google.com/travel/flights/search?tfs=${encodeURIComponent(buildTfs())}&hl=vi&gl=VN&curr=VND`;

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

async function scrape() {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    });
    const page = await ctx.newPage();
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(
          () =>
            document.querySelectorAll('li [aria-label*="đồng Việt Nam"]').length > 0 ||
            /Không có chuyến bay|Không tìm thấy/.test(document.body.innerText),
          null,
          { timeout: 45000 },
        );
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
        // Mở rộng "Hiện thêm chuyến bay" nếu có, để thấy đủ mọi khung giờ
        const more = page.locator('button:has-text("chuyến bay khác"), button:has-text("Hiện thêm")');
        if (await more.count()) {
          await more.first().click().catch(() => {});
          await page.waitForTimeout(2500);
        }
        const labels = await page.$$eval('li', (ls) =>
          ls
            .map((l) => l.querySelector('[aria-label]')?.getAttribute('aria-label') || '')
            .filter((t) => t.includes('đồng Việt Nam')),
        );
        return labels;
      } catch (e) {
        lastErr = e;
        await page.waitForTimeout(3000 * attempt);
      }
    }
    throw lastErr;
  } finally {
    await browser.close();
  }
}

// ---------- chọn lọc ----------
const inRange = (t, a, b) => t >= a && t < b;

function dedupe(flights) {
  const best = new Map();
  for (const f of flights) {
    const k = `${f.airline}|${f.dep}|${f.arr}`;
    if (!best.has(k) || best.get(k).price > f.price) best.set(k, f);
  }
  return [...best.values()];
}

function groupPersonal(flights) {
  const windows = [
    { label: 'Sáng 07:00–12:00', test: (t) => inRange(t, '07:00', '12:00') },
    { label: 'Chiều tối 12:00–22:00', test: (t) => inRange(t, '12:00', '22:00') },
    { label: 'Đêm 22:00–07:00', test: (t) => t >= '22:00' || t < '07:00' },
  ];
  return windows.map((w) => ({
    label: w.label,
    flights: flights.filter((f) => w.test(f.dep)).sort((a, b) => a.price - b.price).slice(0, perWindow),
  }));
}

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

function groupFamily(flights) {
  const vna = flights.filter((f) => f.airline === 'Vietnam Airlines' && f.dep >= '10:00' && f.dep <= '18:00');
  // 3 mốc cách nhau ~4h: quanh 10h, 14h, 18h
  const buckets = [
    { label: 'Quanh 10h (10:00–11:59)', a: '10:00', b: '12:00' },
    { label: 'Quanh 14h (12:00–15:59)', a: '12:00', b: '16:00' },
    { label: 'Quanh 18h (16:00–18:00)', a: '16:00', b: '18:01' },
  ];
  const chosen = [];
  const groups = buckets.map((bk) => {
    const pick = vna.filter((f) => inRange(f.dep, bk.a, bk.b)).sort((x, y) => x.price - y.price)[0];
    if (pick) chosen.push(pick);
    return { label: bk.label, flights: pick ? [pick] : [] };
  });
  // Mốc nào trống → lấy chuyến rẻ nhất còn lại cách các chuyến đã chọn ≥ 3h
  for (const g of groups) {
    if (g.flights.length) continue;
    const alt = vna
      .filter((f) => !chosen.includes(f) && chosen.every((c) => Math.abs(toMin(c.dep) - toMin(f.dep)) >= 180))
      .sort((x, y) => x.price - y.price)[0];
    if (alt) {
      chosen.push(alt);
      g.flights = [alt];
      g.label += ' — trống, thay bằng chuyến cách ≥3h';
    }
  }
  return { groups, vnaCount: vna.length };
}

// ---------- main ----------
const labels = await scrape();
const flights = dedupe(labels.map(parseLabel).filter(Boolean));
const out = {
  query: { mode, from, to, date, adults, children, infants, nonstop_only: true, cabin: 'Phổ thông', one_way: true },
  scanned_at: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false }),
  source: 'Google Flights',
  url,
  total_flights: flights.length,
  airlines: [...new Set(flights.map((f) => f.airline))],
};
if (mode === 'family') {
  const { groups, vnaCount } = groupFamily(flights);
  out.groups = groups;
  out.vna_flights_10_18 = vnaCount;
} else {
  out.groups = groupPersonal(flights);
  out.cheapest_overall = [...flights].sort((a, b) => a.price - b.price)[0] ?? null;
}
out.note = 'Giá "Từ X đồng" theo Google Flights tại thời điểm quét; giá cuối cùng xác nhận trên trang hãng.';
console.log(JSON.stringify(out, null, 2));
