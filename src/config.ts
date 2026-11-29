import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Thiếu biến môi trường ${name} (xem .env.example)`);
  return v;
}

export function loadConfig() {
  const dataDir = process.env.DATA_DIR ?? path.join(os.homedir(), 'assistant-data');
  const workspaceDir = process.env.WORKSPACE_DIR ?? path.join(repoDir, 'workspace');
  return {
    botToken: required('TELEGRAM_BOT_TOKEN'),
    ownerId: Number(required('TELEGRAM_OWNER_ID')),
    claudeBin: process.env.CLAUDE_BIN ?? 'claude',
    repoDir,
    workspaceDir,
    skillsDir: path.join(workspaceDir, '.claude', 'skills'),
    dataDir,
    memoryDir: path.join(dataDir, 'memory'),
    draftsDir: path.join(dataDir, 'skill-drafts'),
    inboxDir: path.join(dataDir, 'inbox'),
    statePath: path.join(dataDir, 'state.json'),
    defaultModel: process.env.DEFAULT_MODEL ?? 'sonnet',
    turnTimeoutMs: Number(process.env.TURN_TIMEOUT_MIN ?? 10) * 60_000,
    staleTaskDays: Number(process.env.STALE_TASK_DAYS ?? 14),
    minFreeDiskBytes: 2 * 1024 ** 3,
    inboxRetentionDays: 7,
    sessionRetentionDays: 30,
  };
}

export type Config = ReturnType<typeof loadConfig>;
