import fs from 'node:fs';
import path from 'node:path';
import { git } from './git.js';
import { parseFrontmatter } from './memory.js';

/**
 * Skill thật nằm ở workspace/.claude/skills/<name>/SKILL.md (trong repo, có git).
 * Claude KHÔNG được ghi thẳng vào đó (hook chặn) — nó ghi bản nháp vào
 * ~/assistant-data/skill-drafts/<name>/, bot hiện nút ✅ Lưu / ✏️ Sửa / 🗑 Bỏ.
 */

export interface SkillInfo {
  name: string;
  description: string;
  model?: string;
  dir: string;
}

/** Telegram command chỉ cho a-z 0-9 _ ; skill name dùng a-z 0-9 -. */
export const toCommand = (name: string) => name.toLowerCase().replace(/-/g, '_');

export class Skills {
  constructor(
    readonly skillsDir: string,
    readonly draftsDir: string,
    readonly repoDir: string,
  ) {
    fs.mkdirSync(draftsDir, { recursive: true });
  }

  list(): SkillInfo[] {
    return readSkillDirs(this.skillsDir);
  }

  listDrafts(): (SkillInfo & { mtimeMs: number })[] {
    return readSkillDirs(this.draftsDir).map((s) => ({
      ...s,
      mtimeMs: fs.statSync(path.join(s.dir, 'SKILL.md')).mtimeMs,
    }));
  }

  findByCommand(cmd: string): SkillInfo | undefined {
    const c = cmd.toLowerCase();
    return this.list().find((s) => toCommand(s.name) === c || s.name === c);
  }

  read(name: string): string | undefined {
    const s = this.list().find((x) => x.name === name || toCommand(x.name) === toCommand(name));
    return s ? fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8') : undefined;
  }

  draftPreview(name: string): string {
    const draft = path.join(this.draftsDir, name, 'SKILL.md');
    const current = path.join(this.skillsDir, name, 'SKILL.md');
    const body = fs.readFileSync(draft, 'utf8');
    const isNew = !fs.existsSync(current);
    return `${isNew ? '🆕 Skill mới' : '✏️ Sửa skill'}: ${name}\n\n${body}`;
  }

  /** Lưu bản nháp thành skill thật, commit và push. Trả về sha + diff để gửi cho người dùng. */
  async saveDraft(name: string): Promise<{ sha: string; diff: string; pushed: boolean; pushError?: string }> {
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error(`Tên skill không hợp lệ: ${name}`);
    const src = path.join(this.draftsDir, name);
    const dst = path.join(this.skillsDir, name);
    if (!fs.existsSync(path.join(src, 'SKILL.md'))) throw new Error(`Không có bản nháp ${name}`);
    fs.mkdirSync(this.skillsDir, { recursive: true });
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });

    const rel = path.relative(this.repoDir, dst);
    await git(this.repoDir, 'add', '-A', '--', rel);
    await git(this.repoDir, 'commit', '-q', '-m', `skill: lưu ${name}`, '--', rel);
    const sha = await git(this.repoDir, 'rev-parse', 'HEAD');
    const diff = await git(this.repoDir, 'show', '--format=', '--unified=1', 'HEAD');
    const push = await this.push();
    return { sha, diff, ...push };
  }

  discardDraft(name: string) {
    fs.rmSync(path.join(this.draftsDir, name), { recursive: true, force: true });
  }

  async revert(sha: string): Promise<{ subject: string; pushed: boolean; pushError?: string }> {
    const subject = await git(this.repoDir, 'log', '-1', '--format=%s', sha);
    await git(this.repoDir, 'revert', '--no-edit', sha);
    const push = await this.push();
    return { subject, ...push };
  }

  private async push(): Promise<{ pushed: boolean; pushError?: string }> {
    try {
      await git(this.repoDir, 'push', '-q');
      return { pushed: true };
    } catch (e) {
      return { pushed: false, pushError: (e as Error).message.split('\n').slice(-3).join(' ') };
    }
  }
}

function readSkillDirs(root: string): SkillInfo[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SkillInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const file = path.join(root, e.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
    out.push({ name: fm.name || e.name, description: fm.description ?? '', model: fm.model, dir: path.join(root, e.name) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
