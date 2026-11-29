import type { Api } from 'grammy';
import type { InlineKeyboard } from 'grammy';
import { escapeHtml, mdToTelegramHtml, splitMarkdown } from './format.js';

/** Gửi Markdown (tự cắt, chuyển HTML, lỗi HTML thì gửi chữ thuần). Nút bấm gắn vào tin cuối. */
export async function sendMarkdown(
  api: Api,
  chatId: number,
  md: string,
  opts: { footer?: string; keyboard?: InlineKeyboard } = {},
) {
  const chunks = splitMarkdown(md || '(trống)');
  for (let i = 0; i < chunks.length; i++) {
    const last = i === chunks.length - 1;
    let html = mdToTelegramHtml(chunks[i]);
    if (last && opts.footer) html += `\n\n<i>${escapeHtml(opts.footer)}</i>`;
    const extra = {
      link_preview_options: { is_disabled: true },
      ...(last && opts.keyboard ? { reply_markup: opts.keyboard } : {}),
    };
    try {
      await api.sendMessage(chatId, html, { parse_mode: 'HTML', ...extra });
    } catch {
      await api.sendMessage(chatId, chunks[i] + (last && opts.footer ? `\n\n${opts.footer}` : ''), extra);
    }
  }
}
