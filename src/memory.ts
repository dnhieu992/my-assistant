import fs from 'node:fs';
import path from 'node:path';
import { git, gitOk } from './git.js';

/**
 * Trí nhớ 3 tầng, nằm ở ~/assistant-data/memory (NGOÀI repo code):
 *   profile.md   — hồ sơ cá nhân, giữ mãi
 *   tasks/*.md   — việc đang dở, mỗi việc 1 file, có frontmatter status/updated
 *   journal.md   — nhật ký kết quả, mỗi việc 1 dòng, giữ mãi
 * Git nội bộ, KHÔNG có remote, pre-push hook luôn chặn.
 */

const PRE_PUSH = `#!/bin/sh
# Do my-assistant cài đặt. Repo memory là dữ liệu riêng tư: push bị cấm tuyệt đối.
echo "memory repo: push bị cấm" >&2
exit 1
`;

const PROFILE_TEMPLATE = `# Hồ sơ cá nhân

<!-- Những điều ổn định về chủ nhân: thói quen, sở thích, thông tin cơ bản.
     Trợ lý tự thêm và báo "📝 đã nhớ: ...". Không tự xoá; chỉ sửa khi được bảo hoặc khi thông tin mới mâu thuẫn. -->
`;

const JOURNAL_TEMPLATE = `# Nhật ký kết quả

<!-- Mỗi việc đã xong/bỏ: 1 dòng "YYYY-MM-DD · <kết quả>". Giữ mãi. -->
`;

export class MemoryRemoteError extends Error {}

export interface TaskInfo {
  slug: string;
  title: string;
  status: string;
  created?: string;
  updated?: string;
  file: string;
}

export class Memory {
  readonly tasksDir: string;

  constructor(readonly dir: string) {
    this.tasksDir = path.join(dir, 'tasks');
  }

  /** Tạo repo nếu chưa có, cài pre-push hook, và kiểm tra KHÔNG có remote. */
  async ensure() {
    fs.mkdirSync(this.tasksDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(this.dir), 0o700);
    const write = (f: string, c: string) => {
      const p = path.join(this.dir, f);
      if (!fs.existsSync(p)) fs.writeFileSync(p, c);
    };
    write('profile.md', PROFILE_TEMPLATE);
    write('journal.md', JOURNAL_TEMPLATE);
    write(path.join('tasks', '.gitkeep'), '');

    if (!fs.existsSync(path.join(this.dir, '.git'))) {
      await git(this.dir, 'init', '-q');
    }
    await git(this.dir, 'config', 'user.name', 'my-assistant');
    await git(this.dir, 'config', 'user.email', 'assistant@localhost');
    // Không cho bất kỳ push nào đi đâu được, kể cả khi ai đó thêm remote.
    await git(this.dir, 'config', 'push.default', 'nothing');
    await git(this.dir, 'config', 'core.hooksPath', '.git/hooks');

    const hook = path.join(this.dir, '.git', 'hooks', 'pre-push');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    if (!fs.existsSync(hook) || fs.readFileSync(hook, 'utf8') !== PRE_PUSH) {
      fs.writeFileSync(hook, PRE_PUSH, { mode: 0o755 });
    }
    fs.chmodSync(hook, 0o755);

    const remotes = await git(this.dir, 'remote');
    if (remotes) {
      throw new MemoryRemoteError(`Repo memory có remote: ${remotes.replace(/\n/g, ', ')}`);
    }
    await this.commit('init / sync');
  }

  async assertNoRemote() {
    const remotes = await git(this.dir, 'remote');
    if (remotes) throw new MemoryRemoteError(`Repo memory có remote: ${remotes}`);
  }

  async commit(message: string): Promise<boolean> {
    await git(this.dir, 'add', '-A');
    const clean = await gitOk(this.dir, 'diff', '--cached', '--quiet');
    if (clean) return false;
    await git(this.dir, 'commit', '-q', '-m', message);
    return true;
  }

  async undoLast(): Promise<string> {
    const count = Number(await git(this.dir, 'rev-list', '--count', 'HEAD'));
    if (count <= 1) return 'Không có thay đổi nào để hoàn tác.';
    const subject = await git(this.dir, 'log', '-1', '--format=%s');
    await git(this.dir, 'revert', '--no-edit', 'HEAD');
    return `Đã hoàn tác thay đổi memory gần nhất: "${subject}"`;
  }

  readProfile(): string {
    try {
      return fs.readFileSync(path.join(this.dir, 'profile.md'), 'utf8');
    } catch {
      return '';
    }
  }

  listTasks(): TaskInfo[] {
    let files: string[] = [];
    try {
      files = fs.readdirSync(this.tasksDir).filter((f) => f.endsWith('.md'));
    } catch {
      return [];
    }
    return files.map((f) => {
      const file = path.join(this.tasksDir, f);
      const content = fs.readFileSync(file, 'utf8');
      const fm = parseFrontmatter(content);
      const heading = content.match(/^#\s+(.+)$/m)?.[1];
      return {
        slug: f.replace(/\.md$/, ''),
        title: fm.title ?? heading ?? f.replace(/\.md$/, ''),
        status: (fm.status ?? 'open').toLowerCase(),
        created: fm.created,
        updated: fm.updated ?? fm.created,
        file,
      };
    });
  }

  openTasks(): TaskInfo[] {
    return this.listTasks().filter((t) => t.status === 'open');
  }

  staleTasks(days: number, now = new Date()): TaskInfo[] {
    const cutoff = now.getTime() - days * 86_400_000;
    return this.openTasks().filter((t) => {
      const ts = t.updated ? Date.parse(t.updated) : fs.statSync(t.file).mtimeMs;
      return !Number.isNaN(ts) && ts < cutoff;
    });
  }

  /** "Giữ" một việc: cập nhật updated = hôm nay. */
  touchTask(slug: string, today: string) {
    const t = this.listTasks().find((x) => x.slug === slug);
    if (!t) return false;
    let c = fs.readFileSync(t.file, 'utf8');
    if (/^updated:.*$/m.test(c)) c = c.replace(/^updated:.*$/m, `updated: ${today}`);
    else if (c.startsWith('---\n')) c = c.replace('---\n', `---\nupdated: ${today}\n`);
    else c = `---\nstatus: open\nupdated: ${today}\n---\n${c}`;
    fs.writeFileSync(t.file, c);
    return true;
  }

  appendJournal(line: string) {
    const p = path.join(this.dir, 'journal.md');
    const cur = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '# Nhật ký kết quả\n';
    fs.writeFileSync(p, `${cur.replace(/\n*$/, '\n')}${line}\n`);
  }

  appendTaskNote(slug: string, note: string) {
    const t = this.listTasks().find((x) => x.slug === slug);
    if (!t) return false;
    fs.appendFileSync(t.file, `${fs.readFileSync(t.file, 'utf8').endsWith('\n') ? '' : '\n'}${note}\n`);
    return true;
  }

  removeTask(slug: string) {
    const t = this.listTasks().find((x) => x.slug === slug);
    if (t) fs.rmSync(t.file, { force: true });
    return Boolean(t);
  }

  /** Ngữ cảnh nạp vào mỗi lượt: hồ sơ + DANH SÁCH việc đang mở (không nạp nội dung). */
  buildContext(): string {
    const profile = this.readProfile().trim();
    const open = this.openTasks();
    const list = open.length
      ? open.map((t) => `- ${t.slug} — ${t.title} (cập nhật ${t.updated ?? '?'})`).join('\n')
      : '(không có)';
    return `## Hồ sơ cá nhân (${path.join(this.dir, 'profile.md')})\n${profile || '(trống)'}\n\n## Việc đang mở (${this.tasksDir}/<slug>.md — chỉ mở file khi liên quan)\n${list}`;
  }
}

export function parseFrontmatter(content: string): Record<string, string> {
  const m = content.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}
