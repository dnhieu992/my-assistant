/**
 * Chuyển Markdown (do Claude viết) sang HTML mà Telegram hỗ trợ
 * (<b> <i> <s> <code> <pre> <a> <blockquote>), và cắt tin nhắn dài.
 */

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function mdToTelegramHtml(md: string): string {
  const slots: string[] = [];
  const hold = (html: string) => `\u0000${slots.push(html) - 1}\u0000`;

  let s = md.replace(/\r\n/g, '\n');

  // 1. Code block ```lang\n...```
  s = s.replace(/```([\w+-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const cls = lang ? ` class="language-${lang}"` : '';
    return hold(`<pre><code${cls}>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
  });

  // 2. Bảng Markdown -> <pre> (Telegram không render bảng)
  s = s.replace(/(^\|.*\|[ \t]*$\n?)+/gm, (block) => {
    const lines = block
      .trimEnd()
      .split('\n')
      .filter((l) => !/^\|[\s:|-]+\|\s*$/.test(l));
    const rows = lines.map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim().replace(/\*\*(.+?)\*\*/g, '$1')),
    );
    const widths: number[] = [];
    for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, [...c].length)));
    const text = rows.map((r) => r.map((c, i) => c + ' '.repeat(widths[i] - [...c].length)).join(' │ ')).join('\n');
    return hold(`<pre>${escapeHtml(text)}</pre>`) + '\n';
  });

  // 3. Inline code
  s = s.replace(/`([^`\n]+)`/g, (_m, code: string) => hold(`<code>${escapeHtml(code)}</code>`));

  // 4. Link [text](url) — giữ chỗ trước khi escape
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, text: string, url: string) =>
    hold(`<a href="${escapeHtml(url).replace(/"/g, '&quot;')}">${escapeHtml(text)}</a>`),
  );

  s = escapeHtml(s);

  // 5. Heading
  s = s.replace(/^#{1,6}\s+(.+?)\s*#*$/gm, '<b>$1</b>');
  // 6. Blockquote (sau escape, ">" thành "&gt;")
  s = s.replace(/(^&gt; ?.*$\n?)+/gm, (block) => {
    const inner = block
      .trimEnd()
      .split('\n')
      .map((l) => l.replace(/^&gt; ?/, ''))
      .join('\n');
    return `<blockquote>${inner}</blockquote>\n`;
  });
  // 7. Bullet
  s = s.replace(/^(\s*)[-*+]\s+/gm, '$1• ');
  // 8. Đậm / nghiêng / gạch
  s = s.replace(/\*\*(?!\s)([\s\S]+?)(?<!\s)\*\*/g, '<b>$1</b>');
  s = s.replace(/__(?!\s)([^_\n]+?)(?<!\s)__/g, '<b>$1</b>');
  s = s.replace(/~~(?!\s)([^~\n]+?)(?<!\s)~~/g, '<s>$1</s>');
  s = s.replace(/(^|[^*\w])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![*\w])/g, '$1<i>$2</i>');
  s = s.replace(/(^|[^\w])_(?![\s_])([^_\n]+?)(?<![\s_])_(?!\w)/g, '$1<i>$2</i>');
  // 9. Dòng kẻ ngang
  s = s.replace(/^\s*([-*_])\1{2,}\s*$/gm, '──────────');

  s = s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => slots[Number(i)]);
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Cắt Markdown thành các đoạn ≤ max ký tự, ưu tiên cắt ở ranh giới đoạn văn,
 * không bao giờ cắt giữa code block (nếu buộc phải cắt thì đóng/mở lại fence).
 */
export function splitMarkdown(md: string, max = 3500): string[] {
  if (md.length <= max) return [md];
  const parts: string[] = [];
  const lines = md.split('\n');
  let cur = '';
  let fence: string | null = null; // dòng mở fence hiện tại

  const push = () => {
    if (!cur.trim()) return;
    if (fence) parts.push(`${cur}\n\`\`\``);
    else parts.push(cur);
    cur = fence ? fence : '';
  };

  for (const line of lines) {
    // dòng quá dài: cắt cứng
    const pieces = line.length > max ? line.match(new RegExp(`[\\s\\S]{1,${max - 10}}`, 'g'))! : [line];
    for (const piece of pieces) {
      if (cur.length + piece.length + 1 > max) push();
      cur = cur ? `${cur}\n${piece}` : piece;
      if (/^```/.test(piece.trim())) fence = fence ? null : piece.trim();
    }
    // ưu tiên ngắt ở dòng trống khi đã gần đầy
    if (!fence && line.trim() === '' && cur.length > max * 0.7) push();
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}
