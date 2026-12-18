import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function runGit(args, cwd) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
}

async function installHooks(cwd, { quiet = false } = {}) {
  const check = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (check.status !== 0) {
    if (!quiet) {
      throw new Error('Not inside a Git repository.');
    }
    return;
  }

  const rootDir = check.stdout.trim();
  const hookFile = path.join(rootDir, '.githooks', 'post-commit');

  try {
    await fs.access(hookFile);
  } catch {
    if (!quiet) {
      throw new Error(`Hook file not found at ${hookFile}`);
    }
    return;
  }

  try {
    await fs.chmod(hookFile, 0o755);
  } catch {
    // Non-fatal on Windows filesystems.
  }

  const cfg = runGit(['config', 'core.hooksPath', '.githooks'], rootDir);
  if (cfg.status !== 0) {
    if (!quiet) {
      throw new Error(`Failed to set core.hooksPath: ${cfg.stderr.trim()}`);
    }
    return;
  }

  if (!quiet) {
    console.log('Configured Git hooks path to ".githooks" (post-commit auto-generator active).');
  }
}

function uninstallHooks(cwd) {
  const cfg = runGit(['config', '--unset', 'core.hooksPath'], cwd);
  if (cfg.status === 0 || cfg.status === 5) {
    console.log('Removed local core.hooksPath configuration.');
  } else {
    throw new Error(`Failed to unset core.hooksPath: ${cfg.stderr.trim()}`);
  }
}

async function main() {
  const action = process.argv[2] || 'install';
  const cwd = process.cwd();

  if (action === 'install') {
    await installHooks(cwd, { quiet: false });
  } else if (action === 'prepare') {
    if (process.env.CI) return;
    await installHooks(cwd, { quiet: true });
  } else if (action === 'uninstall') {
    uninstallHooks(cwd);
  } else {
    console.log('Usage: node scripts/hooks.js [install|uninstall|prepare]');
  }
}

main().catch((err) => {
  console.error(`Hook setup failed: ${err.message}`);
  process.exitCode = 1;
});
