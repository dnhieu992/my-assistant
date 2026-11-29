#!/usr/bin/env node
/**
 * PreToolUse guard — chạy trước mọi lệnh Bash / ghi file của Claude, kể cả ở chế độ toàn quyền.
 * Exit 2 + stderr = chặn, lý do được trả về cho Claude.
 *
 * Đây là lớp chặn "best effort" theo mẫu lệnh, không phải sandbox: nó chặn sai lầm và
 * các lệnh phá hoại rõ ràng, không chống được một kẻ cố tình lách.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOME = '/root';
const DATA = `${HOME}/assistant-data`;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE = path.resolve(HERE, '..', '..');
const SKILLS = path.join(WORKSPACE, '.claude', 'skills');

/** Không được xoá chính nó hoặc bất cứ thứ gì bên trong. */
const DEEP_PROTECTED = [
  '/etc', '/usr', '/boot', '/bin', '/sbin', '/lib', '/lib64',
  '/var/lib/mysql', '/var/lib/docker', '/var/lib/containerd',
  `${HOME}/market-analysis`, `${HOME}/tet-flights`, `${HOME}/personal-kb`, `${HOME}/personal-kb-v2`,
  `${HOME}/actions-runner`, `${HOME}/db-backups`, `${HOME}/.pm2`, `${HOME}/.ssh`,
  `${HOME}/.claude`, `${HOME}/.nvm`, DATA, path.resolve(WORKSPACE, '..'),
];
/** Không được xoá (vì là thư mục cha của thứ cần bảo vệ). */
const ANCESTORS = ['/', HOME, '/var', '/var/lib', '/home', '/opt', '/srv'];

const SERVICES = 'mysql|mysqld|mariadb|docker|containerd|actions\\.runner|ssh|sshd|nginx|caddy|apache2|assistant|pm2';

const BASH_RULES = [
  // --- Không tự sửa lớp bảo vệ ---
  [/\.claude\/(hooks|settings[\w.]*\.json)[\s\S]*(\b(rm|mv|cp|tee|truncate|chmod|ln)\b|sed\s+-i|perl\s+-i|>)|(\b(rm|mv|cp|tee|truncate|chmod|ln)\b|sed\s+-i|perl\s+-i|>)[\s\S]*\.claude\/(hooks|settings[\w.]*\.json)/i,
    'Không được sửa hook/settings bảo vệ của trợ lý.'],
  // --- Phá hoại hệ thống / dịch vụ ---
  [/\b(drop\s+(database|schema|table)|truncate\s+(table\s+)?[`"\w])/i, 'Cấm DROP/TRUNCATE dữ liệu SQL — cần chủ nhân làm tay.'],
  [/\bdocker(-compose)?\b[^|;&\n]*\b(rm|rmi|prune|kill|stop|down|restart|pause)\b/i, 'Cấm dừng/xoá container, image, volume Docker.'],
  [new RegExp(`\\b(systemctl|service)\\b[^|;&\\n]*\\b(stop|disable|mask|kill|restart|reload)\\b[^|;&\\n]*\\b(${SERVICES})\\b|\\bservice\\s+(${SERVICES})\\s+(stop|restart)`, 'i'),
    'Cấm dừng/khởi động lại dịch vụ đang chạy trên VPS.'],
  [/\bpm2\s+(delete|stop|kill|reset|restart|flush)\b/i, 'Cấm thao tác dừng/xoá tiến trình pm2.'],
  [/\b(mkfs(\.\w+)?|fdisk|parted|wipefs)\b|\bdd\b[^|;&\n]*\bof=\/dev\//i, 'Cấm thao tác ổ đĩa.'],
  [/\b(shutdown|reboot|halt|poweroff)\b|\binit\s+[06]\b/i, 'Cấm tắt/khởi động lại VPS.'],
  [/\bkill(all)?\s+(-\w+\s+)*(-1|1)\b|\bkillall\b|\bpkill\b[^|;&\n]*\b(node|mysqld?|docker|containerd|runner)\b/i, 'Cấm kill hàng loạt tiến trình.'],
  [/\b(chmod|chown)\s+(-\w*R\w*\s+)[^|;&\n]*\s\/(\s|$)/i, 'Cấm đổi quyền đệ quy trên /.'],
  [/\bcrontab\s+-r\b|\b(iptables|nft)\s+(-F|flush)|\bufw\s+(disable|reset)\b|\b(userdel|deluser|passwd)\b/i, 'Cấm thay đổi cron/firewall/tài khoản hệ thống.'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'Fork bomb.'],
  [/>\s*\/dev\/(sd|vd|nvme|xvd)/i, 'Cấm ghi thẳng vào thiết bị đĩa.'],
];

function norm(p, cwd) {
  let s = p.replace(/^['"]|['"]$/g, '');
  if (s === '~' || s.startsWith('~/')) s = HOME + s.slice(1);
  s = s.replace(/^\$HOME\b|^\$\{HOME\}/, HOME);
  const star = s.search(/[*?[]/);
  if (star >= 0) s = s.slice(0, star) || '/'; // glob: xét phần tiền tố
  return path.resolve(cwd || WORKSPACE, s || '.');
}

const isWithin = (child, parent) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);

function dangerousRmTargets(cmd, cwd) {
  const bad = [];
  // từng câu lệnh con
  for (const part of cmd.split(/&&|\|\||;|\||\n/)) {
    const m = part.match(/(?:^|\s)(?:sudo\s+)?rm\s+(.*)$/);
    if (!m) continue;
    const tokens = m[1].trim().split(/\s+/);
    const flags = tokens.filter((t) => t.startsWith('-')).join('');
    if (!/r|R|recursive/.test(flags)) continue;
    for (const t of tokens.filter((x) => !x.startsWith('-'))) {
      const target = norm(t, cwd);
      if (isWithin(target, path.join(WORKSPACE, 'tmp')) && target !== path.join(WORKSPACE, 'tmp')) continue;
      if (ANCESTORS.includes(target) || DEEP_PROTECTED.some((p) => isWithin(target, p) || isWithin(p, target))) {
        bad.push(target);
      }
    }
  }
  return bad;
}

export function check(toolName, input = {}, cwd = WORKSPACE) {
  if (toolName === 'Bash') {
    const cmd = String(input.command ?? '');
    // --- Dữ liệu riêng tư không được rời VPS ---
    const touchesData = /assistant-data/.test(cmd) || (cwd && isWithin(path.resolve(cwd), DATA));
    if (touchesData) {
      if (/\bgit\b/.test(cmd) && /\b(push|remote|bundle|send-pack|subtree)\b/.test(cmd)) {
        return 'assistant-data là dữ liệu riêng tư: cấm push / thêm remote.';
      }
      if (/--no-verify|core\.hookspath|hooks\/pre-push/i.test(cmd)) return 'Không được vô hiệu hoá hook bảo vệ của repo memory.';
      if (/\b(curl|wget|scp|rsync|sftp|ftp|nc|ncat|socat|rclone|aws|gsutil|gh|mail|sendmail)\b/.test(cmd)) {
        return 'Không được gửi dữ liệu trong assistant-data ra ngoài.';
      }
    }
    for (const [re, reason] of BASH_RULES) if (re.test(cmd)) return reason;
    const rm = dangerousRmTargets(cmd, cwd);
    if (rm.length) return `Cấm xoá đệ quy vùng được bảo vệ: ${rm.join(', ')}`;
    if (/(^|\s|;|&&)cd\s+[^;&|]*assistant-data[\s\S]*\bgit\s+(push|remote)/.test(cmd)) return 'Cấm push repo memory.';
    if (cwd && isWithin(path.resolve(cwd), DATA) && /\bgit\s+(push|remote)\b/.test(cmd)) return 'Cấm push repo memory.';
    return null;
  }
  const file = input.file_path ?? input.notebook_path ?? input.path;
  if (file) {
    const p = norm(String(file), cwd);
    if (isWithin(p, SKILLS)) {
      return `Không ghi thẳng vào .claude/skills. Ghi bản nháp vào ${DATA}/skill-drafts/<tên>/SKILL.md — bot sẽ hiện nút ✅ Lưu cho chủ nhân.`;
    }
    if (isWithin(p, path.join(WORKSPACE, '.claude', 'hooks')) || /\/\.claude\/settings[\w.]*\.json$/.test(p)) {
      return 'Không được sửa hook/settings bảo vệ của trợ lý.';
    }
    if (isWithin(p, `${DATA}/memory/.git`)) return 'Không được sửa .git của repo memory.';
    if (p !== WORKSPACE && DEEP_PROTECTED.filter((d) => d !== DATA && d !== path.resolve(WORKSPACE, '..')).some((d) => isWithin(p, d))) {
      return `Vùng được bảo vệ (${p}) — chỉ sửa khi chủ nhân yêu cầu rõ ràng và tự làm tay.`;
    }
  }
  return null;
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let data = {};
  try {
    data = JSON.parse(raw || '{}');
  } catch {
    process.exit(0);
  }
  const reason = check(data.tool_name, data.tool_input, data.cwd);
  if (reason) {
    process.stderr.write(`⛔ guard: ${reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
