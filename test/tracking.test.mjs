import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyReport, fullReport, mergeScans, toSnapshot, validateSpec } from '../dist/tracking.js';

const f = (date, dep, airline, price, extra = {}) => ({ date, dep, arr: '23:00', airline, price, ...extra });

const personalScan = (prices, scanned_at) => ({
  query: { mode: 'personal', date_from: '2026-12-26', date_to: '2026-12-27' },
  scanned_at,
  url: 'https://g/1',
  urls_by_date: { '2026-12-26': 'https://g/26', '2026-12-27': 'https://g/27' },
  daily: [
    { date: '2026-12-26', cheapest: prices[0], morning: { price: prices[0] }, afternoon: null, night: { price: prices[0] + 100000 } },
    { date: '2026-12-27', cheapest: prices[1], morning: null, afternoon: { price: prices[1] }, night: null },
  ],
  groups: [
    { label: 'Sáng 07:00–12:00', flights: [f('2026-12-26', '08:00', 'Vietjet', prices[0])] },
    { label: 'Chiều tối 12:00–22:00', flights: [f('2026-12-27', '18:10', 'Vietjet', prices[1], { promo_suspect: true, below_median_pct: 30 })] },
    { label: 'Đêm 22:00–07:00', flights: [] },
  ],
  cheapest_overall: prices[0] < prices[1] ? f('2026-12-26', '08:00', 'Vietjet', prices[0]) : f('2026-12-27', '18:10', 'Vietjet', prices[1]),
  failed_dates: [],
  skipped_dates: [],
});

const spec = {
  id: 'sgn-han-tet',
  title: 'Vé SGN→HAN 26–27/12',
  mode: 'personal',
  from: 'SGN',
  to: 'HAN',
  date_from: '2026-12-26',
  date_to: '2026-12-27',
  status: 'active',
};

test('validateSpec', () => {
  assert.equal(validateSpec(spec), null);
  assert.match(validateSpec({ ...spec, from: 'sgn' }), /from\/to/);
  assert.match(validateSpec({ ...spec, date_from: '2026-12-30' }), /date_from/);
  assert.match(validateSpec({ ...spec, id: 'Có Dấu' }), /id/);
});

test('snapshot + báo cáo so sánh qua nhiều ngày', () => {
  const s1 = personalScan([1800000, 1700000], '07:15 30/11');
  const s2 = personalScan([1800000, 1600000], '07:15 1/12');
  const s3 = personalScan([1500000, 1650000], '07:15 2/12');
  const history = [toSnapshot(s1, '2026-11-30'), toSnapshot(s2, '2026-12-01'), toSnapshot(s3, '2026-12-02')];
  assert.equal(history[0].overall.price, 1700000);
  assert.deepEqual(history[0].by_date['2026-12-26'].windows, { morning: 1800000, afternoon: null, night: 1900000 });

  const md = dailyReport({ ...spec, history }, s3);
  assert.match(md, /Lần quét thứ 3/);
  assert.match(md, /Rẻ nhất hôm nay: 1\.500\.000đ/);
  assert.match(md, /So với lần trước: ↓ 100\.000đ \(-6%\)/);
  assert.match(md, /chính là hôm nay 🔥/);
  assert.match(md, /đang giảm/);
  assert.match(md, /\| T7 26\/12 ⭐ \| 1\.5tr \| – \| 1\.6tr \| ↓0\.3tr \|/);
  assert.match(md, /🔥 Giảm mạnh: T7 26\/12 1\.8tr → 1\.5tr \(−17%\)/);
  assert.match(md, /Nghi giá khuyến mãi/);
  assert.match(md, /https:\/\/g\/26/);

  const full = fullReport(spec, s3);
  assert.match(full, /Sáng 07:00–12:00/);
  assert.match(full, /1\.500\.000đ/);
});

test('lần đầu (mốc) không có so sánh, giá tăng thì báo ↑', () => {
  const s1 = personalScan([1500000, 1600000], 'a');
  const s2 = personalScan([1700000, 1600000], 'b');
  const md1 = dailyReport({ ...spec, history: [toSnapshot(s1, 'd1')] }, s1);
  assert.doesNotMatch(md1, /So với lần trước/);
  const md2 = dailyReport({ ...spec, history: [toSnapshot(s1, 'd1'), toSnapshot(s2, 'd2')] }, s2);
  assert.match(md2, /So với lần trước: ↑ 100\.000đ \(\+7%\)/);
  assert.match(md2, /Thấp nhất từng thấy: 1\.500\.000đ \(Vietjet 08:00 T7 26\/12\)/);
});

test('family snapshot', () => {
  const scan = {
    query: { mode: 'family' },
    scanned_at: 'x',
    daily: [
      { date: '2026-12-19', slots: [{ flight: f('2026-12-19', '10:00', 'Vietnam Airlines', 6900000) }, { flight: f('2026-12-19', '15:05', 'Vietnam Airlines', 6100000) }, { flight: null }] },
    ],
    failed_dates: [],
  };
  const snap = toSnapshot(scan, 'd');
  assert.deepEqual(snap.by_date['2026-12-19'], { min: 6100000, slots: [6900000, 6100000, null] });
  assert.equal(snap.overall.dep, '15:05');
  const md = dailyReport({ ...spec, mode: 'family', history: [snap] }, scan);
  assert.match(md, /\| T7 19\/12 ⭐ \| 6\.9tr \| 6\.1tr \| – \|/);
});

test('mergeScans: ngày lỗi được thay bằng lần quét lại', () => {
  const a = { query: { mode: 'personal' }, daily: [{ date: 'd1', cheapest: 1 }, { date: 'd2', error: 'x' }], failed_dates: [{ date: 'd2' }], groups: [{ flights: [] }, { flights: [] }, { flights: [] }], total_flights: 10, cheapest_overall: { price: 5 } };
  const b = { query: { mode: 'personal' }, daily: [{ date: 'd2', cheapest: 2 }], failed_dates: [], groups: [{ flights: [{ price: 3 }] }, { flights: [] }, { flights: [] }], total_flights: 4, cheapest_overall: { price: 3 } };
  const m = mergeScans(a, b);
  assert.deepEqual(m.failed_dates, []);
  assert.equal(m.daily[1].cheapest, 2);
  assert.equal(m.cheapest_overall.price, 3);
  assert.equal(m.groups[0].flights[0].price, 3);
});
