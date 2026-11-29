import { spawn } from 'node:child_process';

export interface ToolEvent {
  name: string;
  input: Record<string, unknown>;
}

export interface RateLimitInfo {
  message: string;
  resetAt?: number; // epoch ms
}

export interface RunResult {
  sessionId?: string;
  text: string;
  isError: boolean;
  skills: string[];
  killedReason?: 'timeout' | 'stopped';
  rateLimit?: RateLimitInfo;
  stderr: string;
  exitCode: number | null;
}

export interface RunOptions {
  bin: string;
  cwd: string;
  prompt: string;
  model: string;
  sessionId?: string;
  appendSystemPrompt?: string;
  timeoutMs: number;
  onTool?: (ev: ToolEvent) => void;
  onSession?: (id: string) => void;
}

/** Trạng thái tích luỹ khi đọc stream-json. Tách riêng để test được. */
export interface StreamAcc {
  sessionId?: string;
  lastText: string;
  resultText?: string;
  isError: boolean;
  skills: string[];
  sawResult: boolean;
}

export function newAcc(): StreamAcc {
  return { lastText: '', isError: false, skills: [], sawResult: false };
}

/** Xử lý một dòng JSON của `claude -p --output-format stream-json --verbose`. */
export function parseStreamLine(
  line: string,
  acc: StreamAcc,
  cb: { onTool?: (ev: ToolEvent) => void; onSession?: (id: string) => void } = {},
) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg: any;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.session_id && msg.session_id !== acc.sessionId) {
    acc.sessionId = msg.session_id;
    cb.onSession?.(msg.session_id);
  }
  if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
    const texts: string[] = [];
    for (const block of msg.message.content) {
      if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      if (block.type === 'tool_use') {
        const input = (block.input ?? {}) as Record<string, unknown>;
        if (block.name === 'Skill') {
          const s = String(input.skill ?? input.command ?? input.name ?? '').replace(/^\//, '');
          if (s && !acc.skills.includes(s)) acc.skills.push(s);
        }
        cb.onTool?.({ name: block.name, input });
      }
    }
    if (texts.length) acc.lastText = texts.join('\n');
  }
  if (msg.type === 'result') {
    acc.sawResult = true;
    acc.isError = Boolean(msg.is_error) || (msg.subtype && msg.subtype !== 'success');
    if (typeof msg.result === 'string') acc.resultText = msg.result;
  }
}

const LIMIT_RE = /(usage limit|limit reached|rate[ _-]?limit|out of (extra )?usage|hit your limit)/i;

/** Nhận diện thông báo hết lượt subscription và cố lấy giờ mở lại. */
export function detectRateLimit(text: string, now = new Date()): RateLimitInfo | undefined {
  if (!LIMIT_RE.test(text)) return undefined;
  const info: RateLimitInfo = { message: text.trim().slice(0, 300) };
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) {
    info.resetAt = Number(epoch[1]) * 1000;
    return info;
  }
  const m = text.match(/resets?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (m) {
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const ap = m[3]?.toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    info.resetAt = d.getTime();
  }
  return info;
}

export interface RunHandle {
  stop(): void;
  done: Promise<RunResult>;
}

export function runClaude(opts: RunOptions): RunHandle {
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
    '--model',
    opts.model,
  ];
  if (opts.appendSystemPrompt) args.push('--append-system-prompt', opts.appendSystemPrompt);
  if (opts.sessionId) args.push('--resume', opts.sessionId);

  const child = spawn(opts.bin, args, {
    cwd: opts.cwd,
    env: { ...process.env, IS_SANDBOX: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true, // để kill được cả nhóm tiến trình con (bash, tool...)
  });

  const acc = newAcc();
  let stderr = '';
  let buf = '';
  let killedReason: RunResult['killedReason'];

  const killTree = (reason: 'timeout' | 'stopped') => {
    if (child.exitCode !== null || killedReason) return;
    killedReason = reason;
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {
      /* đã chết */
    }
    setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* đã chết */
      }
    }, 5000).unref();
  };

  const timer = setTimeout(() => killTree('timeout'), opts.timeoutMs);

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      parseStreamLine(line, acc, { onTool: opts.onTool, onSession: opts.onSession });
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (c: string) => {
    stderr = (stderr + c).slice(-8000);
  });

  child.stdin.end(opts.prompt);

  const done = new Promise<RunResult>((resolve) => {
    const finish = (code: number | null) => {
      clearTimeout(timer);
      if (buf) parseStreamLine(buf, acc, { onTool: opts.onTool, onSession: opts.onSession });
      const text = (acc.resultText ?? acc.lastText ?? '').trim();
      const isError = acc.isError || (!acc.sawResult && !killedReason) || (code !== 0 && !killedReason);
      const rateLimit = isError ? detectRateLimit(`${text}\n${stderr}`) : undefined;
      resolve({
        sessionId: acc.sessionId,
        text,
        isError,
        skills: acc.skills,
        killedReason,
        rateLimit,
        stderr,
        exitCode: code,
      });
    };
    child.on('error', (err) => {
      stderr += `\n${err.message}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code));
  });

  return { stop: () => killTree('stopped'), done };
}

/** Mô tả ngắn một lần gọi tool cho tin nhắn tiến độ. */
export function describeTool(ev: ToolEvent): string | undefined {
  const i = ev.input;
  const s = (v: unknown, n = 70) => {
    const str = String(v ?? '').replace(/\s+/g, ' ').trim();
    return str.length > n ? `${str.slice(0, n - 1)}…` : str;
  };
  const base = (p: unknown) => String(p ?? '').split('/').slice(-2).join('/');
  switch (ev.name) {
    case 'WebSearch':
      return `🔍 Tìm web: "${s(i.query)}"`;
    case 'WebFetch': {
      try {
        return `📄 Đọc ${new URL(String(i.url)).hostname}`;
      } catch {
        return `📄 Đọc ${s(i.url)}`;
      }
    }
    case 'Read':
      return `📖 Đọc file ${base(i.file_path)}`;
    case 'Write':
      return `✍️ Ghi file ${base(i.file_path)}`;
    case 'Edit':
    case 'MultiEdit':
      return `✏️ Sửa file ${base(i.file_path)}`;
    case 'Bash':
      return `💻 ${s(i.description || i.command, 60)}`;
    case 'Grep':
    case 'Glob':
      return `🔎 Tìm "${s(i.pattern, 40)}"`;
    case 'Skill':
      return `🧩 Dùng skill ${s(i.skill ?? i.command)}`;
    case 'Task':
    case 'Agent':
      return `🤖 Subagent: ${s(i.description, 50)}`;
    case 'TodoWrite':
      return undefined;
    default:
      return `🔧 ${ev.name}`;
  }
}
