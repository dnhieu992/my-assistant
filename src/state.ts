import fs from 'node:fs';
import path from 'node:path';

export interface PendingRetry {
  prompt: string;
  forcedSkill?: string;
  at: number; // epoch ms
  armed: boolean; // người dùng đã bấm ✅
}

export interface State {
  sessionId?: string;
  model: string;
  pendingRetry?: PendingRetry;
  /** slug task -> epoch ms lần cuối đã hỏi "còn cần không?" */
  staleAsked: Record<string, number>;
  /** sha các commit skill do bot tạo, mới nhất ở cuối (cho /undo) */
  skillCommits: string[];
  cleanShutdown: boolean;
  lastDiskWarn?: number;
  /** Ngày (YYYY-MM-DD giờ VN) đã chạy quét theo dõi vé hằng ngày */
  lastTrackingRun?: string;
}

export class StateStore {
  state: State;

  constructor(private file: string, defaultModel: string) {
    this.state = { model: defaultModel, staleAsked: {}, skillCommits: [], cleanShutdown: true };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.state = { ...this.state, ...raw };
    } catch {
      /* lần đầu chạy */
    }
  }

  update(fn: (s: State) => void) {
    fn(this.state);
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
