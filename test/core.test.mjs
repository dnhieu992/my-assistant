import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mdToTelegramHtml, splitMarkdown } from '../dist/telegram/format.js';
import { detectRateLimit, newAcc, parseStreamLine } from '../dist/claude.js';
import { buildPrompt, footer } from '../dist/agent.js';
import { parseFrontmatter } from '../dist/memory.js';

test('markdown -> telegram html', () => {
  const html = mdToTelegramHtml('# Tiêu đề\n**đậm** và *nghiêng*, `a<b>`\n- mục 1\n[link](https://x.com/a?b=1&c=2)');
  assert.match(html, /<b>Tiêu đề<\/b>/);
  assert.match(html, /<b>đậm<\/b>/);
  assert.match(html, /<i>nghiêng<\/i>/);
  assert.match(html, /<code>a&lt;b&gt;<\/code>/);
  assert.match(html, /• mục 1/);
  assert.match(html, /<a href="https:\/\/x.com\/a\?b=1&amp;c=2">link<\/a>/);
});

test('snake_case và dấu < không bị phá', () => {
  const html = mdToTelegramHtml('biến my_var_name và 3 < 5');
  assert.equal(html, 'biến my_var_name và 3 &lt; 5');
});

test('code block được escape và giữ nguyên', () => {
  const html = mdToTelegramHtml('```ts\nconst a = 1 < 2 && **x**;\n```');
  assert.equal(html, '<pre><code class="language-ts">const a = 1 &lt; 2 &amp;&amp; **x**;</code></pre>');
});

test('bảng -> pre căn cột', () => {
  const html = mdToTelegramHtml('| Hãng | Giá |\n|---|---|\n| Vietjet | 1.250k |\n| Bamboo | 1.4tr |');
  assert.match(html, /^<pre>Hãng    │ Giá   \nVietjet │ 1.250k\nBamboo  │ 1.4tr <\/pre>$/);
});

test('split không cắt giữa code block', () => {
  const md = 'a'.repeat(50) + '\n```\n' + 'x\n'.repeat(80) + '```\n' + 'b'.repeat(50);
  const parts = splitMarkdown(md, 100);
  assert.ok(parts.length > 1);
  for (const p of parts) {
    assert.ok(p.length <= 110, `chunk dài ${p.length}`);
    assert.equal((p.match(/```/g) ?? []).length % 2, 0, `fence lẻ trong: ${p}`);
  }
});

test('stream-json: session, skill, result', () => {
  const acc = newAcc();
  const tools = [];
  const lines = [
    { type: 'system', subtype: 'init', session_id: 'abc' },
    { type: 'assistant', session_id: 'abc', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'baogia' } }] } },
    { type: 'assistant', session_id: 'abc', message: { content: [{ type: 'tool_use', name: 'WebSearch', input: { query: 'vé' } }] } },
    { type: 'assistant', session_id: 'abc', message: { content: [{ type: 'text', text: 'nháp' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'Kết quả cuối', session_id: 'abc' },
  ];
  for (const l of lines) parseStreamLine(JSON.stringify(l), acc, { onTool: (e) => tools.push(e.name) });
  assert.equal(acc.sessionId, 'abc');
  assert.deepEqual(acc.skills, ['baogia']);
  assert.deepEqual(tools, ['Skill', 'WebSearch']);
  assert.equal(acc.resultText, 'Kết quả cuối');
  assert.equal(acc.isError, false);
});

test('nhận diện hết lượt', () => {
  assert.equal(detectRateLimit('Claude AI usage limit reached|1767225600').resetAt, 1767225600000);
  const now = new Date(2026, 10, 29, 10, 0);
  const r = detectRateLimit("You've hit your limit · resets 3pm", now);
  assert.equal(new Date(r.resetAt).getHours(), 15);
  assert.equal(detectRateLimit('Lỗi mạng'), undefined);
});

test('gom tin nhắn + ép skill + footer', () => {
  const { prompt, forcedSkill } = buildPrompt([
    { text: 'tìm vé', files: [] },
    { text: 'chỉ buổi sáng', files: ['/x/a.jpg'], forcedSkill: 've-may-bay' },
  ]);
  assert.equal(forcedSkill, 've-may-bay');
  assert.match(prompt, /BẮT BUỘC: gọi Skill tool với skill "ve-may-bay"/);
  assert.match(prompt, /\(1\) tìm vé/);
  assert.match(prompt, /\(2\) chỉ buổi sáng\n\[Tệp đính kèm/);
  assert.equal(footer([]), '🧩 không dùng skill');
  assert.equal(footer(['a'], 'b'), '🧩 skill: a · ⚠️ đã yêu cầu skill "b" nhưng không được dùng');
});

test('frontmatter', () => {
  assert.deepEqual(parseFrontmatter('---\ntitle: "Vé"\nstatus: open\n---\n# x'), { title: 'Vé', status: 'open' });
});
