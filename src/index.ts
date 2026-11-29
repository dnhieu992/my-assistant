import { execFileSync } from 'node:child_process';
import { createBot } from './bot.js';
import { loadConfig } from './config.js';
import { claudeProjectDir, fmtBytes, freeDiskBytes, pruneOlderThan } from './housekeeping.js';
import { Memory, MemoryRemoteError } from './memory.js';
import { Skills } from './skills.js';
import { StateStore } from './state.js';

/** systemd: RestartPreventExitStatus=78 → không tự khởi động lại khi lỗi cấu hình/bảo mật. */
const EXIT_FATAL = 78;

async function main() {
  const cfg = loadConfig();
  const store = new StateStore(cfg.statePath, cfg.defaultModel);
  const memory = new Memory(cfg.memoryDir);
  const skills = new Skills(cfg.skillsDir, cfg.draftsDir, cfg.repoDir);
  const { bot, agent, syncCommands, tracker } = createBot({ cfg, store, memory, skills });
  const notify = (text: string) => bot.api.sendMessage(cfg.ownerId, text).catch((e) => console.error('notify', e));

  try {
    await memory.ensure();
  } catch (e) {
    const msg = e instanceof MemoryRemoteError ? `🚨 ${e.message}\nBot KHÔNG khởi động để tránh lộ dữ liệu. Xoá remote rồi restart.` : `🚨 Lỗi memory: ${(e as Error).message}`;
    console.error(msg);
    await notify(msg);
    process.exit(EXIT_FATAL);
  }

  const crashed = !store.state.cleanShutdown;
  store.update((s) => (s.cleanShutdown = false));

  let version = '?';
  try {
    version = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: cfg.repoDir }).toString().trim();
  } catch {
    /* không phải git repo */
  }

  // ---- Dọn dẹp định kỳ + cảnh báo disk ----
  const housekeeping = () => {
    try {
      const a = pruneOlderThan(cfg.inboxDir, cfg.inboxRetentionDays);
      const current = store.state.sessionId;
      const projDir = claudeProjectDir(cfg.workspaceDir);
      const keep = new Set(current ? [`${projDir}/${current}.jsonl`] : []);
      const b = pruneOlderThan(projDir, cfg.sessionRetentionDays, keep);
      if (a || b) console.log(`housekeeping: xoá ${a} file inbox, ${b} file phiên cũ`);
      const free = freeDiskBytes();
      const last = store.state.lastDiskWarn ?? 0;
      if (free < cfg.minFreeDiskBytes && Date.now() - last > 6 * 3600_000) {
        store.update((s) => (s.lastDiskWarn = Date.now()));
        void notify(`⚠️ Disk VPS chỉ còn ${fmtBytes(free)} trống. Bot tạm ngừng nhận file — cần dọn bớt.`);
      }
    } catch (e) {
      console.error('housekeeping', e);
    }
  };
  housekeeping();
  setInterval(housekeeping, 6 * 3600_000).unref();

  agent.scheduleRetry();
  // Theo dõi giá vé: kiểm tra mỗi phút (tới giờ thì quét hằng ngày, chạy bù nếu lỡ giờ)
  setTimeout(() => void tracker.tick(), 15_000).unref();
  setInterval(() => void tracker.tick(), 60_000).unref();
  await syncCommands().catch((e) => console.error('setMyCommands', e));

  const shutdown = async (sig: string) => {
    console.log(`nhận ${sig}, dừng bot`);
    agent.stop();
    store.update((s) => (s.cleanShutdown = true));
    await bot.stop();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await notify(`🟢 Bot đã khởi động (${version})${crashed ? ' — sau một lần dừng bất thường' : ''}.`);
  await bot.start({
    drop_pending_updates: false,
    onStart: (me) => console.log(`bot @${me.username} đang chạy`),
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
