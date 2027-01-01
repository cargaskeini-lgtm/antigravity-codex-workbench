import path from 'node:path';
import { resolveCodexBinary } from '../server/codex-runner.mjs';

// Antigravity launched from the desktop may not inherit Codex Desktop's PATH.
// Change only this process and let the original CLI discovery run as usual.
if (process.platform === 'win32') {
  try {
    const exe = resolveCodexBinary();
    if (path.isAbsolute(exe) && path.basename(exe).toLowerCase() === 'codex.exe') {
      process.env.PATH = [path.dirname(exe), process.env.PATH].filter(Boolean).join(path.delimiter);
    }
  } catch {
    // Keep the upstream fallback search and codex_check diagnostics available.
  }
}
