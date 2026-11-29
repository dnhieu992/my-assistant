import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Xoá file cũ hơn `days` ngày trong thư mục (đệ quy), bỏ qua `keep`. Trả số file đã xoá. */
export function pruneOlderThan(dir: string, days: number, keep: Set<string> = new Set()): number {
  const cutoff = Date.now() - days * 86_400_000;
  let removed = 0;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (keep.has(p)) continue;
    if (e.isDirectory()) {
      removed += pruneOlderThan(p, days, keep);
      try {
        if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
      } catch {
        /* bỏ qua */
      }
    } else if (fs.statSync(p).mtimeMs < cutoff) {
      fs.rmSync(p, { force: true });
      removed++;
    }
  }
  return removed;
}

/** Thư mục Claude Code lưu lịch sử phiên cho một cwd cụ thể (chỉ của workspace bot, không đụng project khác). */
export function claudeProjectDir(cwd: string): string {
  return path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

export function freeDiskBytes(p = '/'): number {
  const s = fs.statfsSync(p);
  return s.bavail * s.bsize;
}

export function fmtBytes(n: number): string {
  if (n > 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)}G`;
  return `${Math.round(n / 1024 ** 2)}M`;
}
