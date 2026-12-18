import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import moment from 'moment';
import simpleGit from 'simple-git';
import { buildConfig } from './config.js';
import { createSeededRng, generateCommitTimestampsForDay } from './randomizer.js';
import { getTodayUtcDate } from './calendar.js';
import { summarizeContributions } from './generator.js';

/**
 * Creates a configured simple-git instance scoped to `repoPath`.
 *
 * @param {string} [repoPath]
 */
function createGitClient(repoPath = process.cwd()) {
  const resolved = path.resolve(repoPath);
  return simpleGit({
    baseDir: resolved,
    binary: 'git',
    maxConcurrentProcesses: 4,
    trimmed: true,
  });
}

/**
 * Runs a raw git command and captures stdout/stderr.
 *
 * @param {string[]} args
 * @param {object} options
 * @param {string} options.cwd
 * @param {Buffer|string} [options.input]
 * @param {Record<string, string>} [options.env]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runGitProcess(args, { cwd, input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });

    if (input !== undefined && input !== null) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

/**
 * Reads a git config value safely (local or global), returning null if unset.
 */
async function readGitConfigValue(git, key) {
  try {
    const result = await git.getConfig(key);
    const value = result?.value?.trim();
    return value || null;
  } catch {
    return null;
  }
}

/**
 * Verifies that Git author identity (`user.name` and `user.email`) is configured.
 *
 * @param {string} [repoPath]
 * @returns {Promise<{ valid: boolean, name: string|null, email: string|null, missing: string[] }>}
 */
export async function verifyGitIdentity(repoPath = process.cwd()) {
  const git = createGitClient(repoPath);
  const name = await readGitConfigValue(git, 'user.name');
  const email = await readGitConfigValue(git, 'user.email');

  const missing = [];
  if (!name) missing.push('user.name');
  if (!email) missing.push('user.email');

  return {
    valid: missing.length === 0,
    name,
    email,
    missing,
  };
}

/**
 * Inspects repository status, Git identity, remotes, and latest commit without mutating state.
 *
 * @param {string} [repoPath]
 */
export async function getRepoStatus(repoPath = process.cwd()) {
  const resolvedPath = path.resolve(repoPath);
  const git = createGitClient(resolvedPath);

  let isRepo = false;
  try {
    isRepo = await git.checkIsRepo();
  } catch (err) {
    return {
      isRepo: false,
      repoPath: resolvedPath,
      error: `Failed to check Git repository status: ${err.message}`,
    };
  }

  const identity = await verifyGitIdentity(resolvedPath);

  if (!isRepo) {
    return {
      isRepo: false,
      repoPath: resolvedPath,
      identity,
      message: 'Not a Git repository yet. Run "git init -b main" to initialize locally.',
    };
  }

  const rootDir = (await git.revparse(['--show-toplevel'])).trim();
  const status = await git.status();
  const remotes = await git.getRemotes(true);

  let hasCommits = false;
  let latestCommit = null;
  let isDetachedHead = false;

  const symRef = await runGitProcess(['symbolic-ref', '-q', 'HEAD'], { cwd: resolvedPath });
  isDetachedHead = symRef.code !== 0;

  try {
    const log = await git.log({ maxCount: 1 });
    if (log.latest) {
      hasCommits = true;
      latestCommit = {
        hash: log.latest.hash,
        date: log.latest.date,
        message: log.latest.message,
        authorName: log.latest.author_name,
        authorEmail: log.latest.author_email,
      };
    }
  } catch {
    hasCommits = false;
  }

  let gitDir = path.join(rootDir, '.git');
  try {
    const rawGitDir = (await git.revparse(['--git-dir'])).trim();
    gitDir = path.resolve(resolvedPath, rawGitDir);
  } catch {
    // Keep default fallback.
  }

  let inProgressOp = false;
  for (const sentinel of ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply']) {
    try {
      await fs.access(path.join(gitDir, sentinel));
      inProgressOp = true;
      break;
    } catch {
      // Sentinel absent.
    }
  }

  return {
    isRepo: true,
    repoPath: resolvedPath,
    rootDir,
    gitDir,
    branch: status.current || 'HEAD (unborn)',
    isDetachedHead,
    inProgressOp,
    tracking: status.tracking || null,
    hasCommits,
    latestCommit,
    identity,
    remotes: remotes.map((r) => ({
      name: r.name,
      fetchUrl: r.refs.fetch,
      pushUrl: r.refs.push,
    })),
    workingTree: {
      isClean: status.isClean(),
      staged: status.staged,
      modified: status.modified,
      notAdded: status.not_added,
      deleted: status.deleted,
      renamed: status.renamed,
      conflicted: status.conflicted,
      ahead: status.ahead,
      behind: status.behind,
    },
  };
}

/**
 * Reads commit history to identify existing commits and dates already populated by status-gen.
 *
 * @param {string} [repoPath]
 * @param {string} [commitTag='[status-gen]']
 */
export async function getGeneratedRepoHistory(repoPath = process.cwd(), commitTag = '[status-gen]') {
  const resolvedPath = path.resolve(repoPath);
  const res = await runGitProcess(['log', '--format=%aI%x09%s'], { cwd: resolvedPath });

  if (res.code !== 0) {
    return {
      totalCommits: 0,
      generatedCommits: 0,
      generatedDates: new Set(),
      dateCommitCounts: new Map(),
      firstGeneratedDate: null,
      lastGeneratedDate: null,
    };
  }

  const lines = res.stdout.split(/\r?\n/).filter(Boolean);
  const generatedDates = new Set();
  const dateCommitCounts = new Map();
  let generatedCommits = 0;

  for (const line of lines) {
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) continue;
    const authorIso = line.slice(0, tabIdx).trim();
    const subject = line.slice(tabIdx + 1).trim();

    if (subject.includes(commitTag)) {
      generatedCommits += 1;
      const dateMatch = subject.match(/\b(\d{4}-\d{2}-\d{2})\b/);
      const dateStr = dateMatch ? dateMatch[1] : moment.utc(authorIso).format('YYYY-MM-DD');
      generatedDates.add(dateStr);
      dateCommitCounts.set(dateStr, (dateCommitCounts.get(dateStr) || 0) + 1);
    }
  }

  const sortedDates = [...generatedDates].sort();

  return {
    totalCommits: lines.length,
    generatedCommits,
    generatedDates,
    dateCommitCounts,
    firstGeneratedDate: sortedDates[0] || null,
    lastGeneratedDate: sortedDates[sortedDates.length - 1] || null,
  };
}

/**
 * Loads processed dates and per-day entries from previous non-simulated runs.
 */
async function loadPreviousPlanState(rootDir, dataFileRel, hasGeneratedCommits) {
  if (!hasGeneratedCommits) {
    return { processedDates: new Set(), existingByDate: new Map() };
  }

  try {
    const raw = await fs.readFile(path.resolve(rootDir, dataFileRel), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.simulated === false && Array.isArray(parsed.contributions)) {
      const processedDates = new Set();
      const existingByDate = new Map();
      for (const entry of parsed.contributions) {
        if (entry?.date) {
          processedDates.add(entry.date);
          existingByDate.set(entry.date, entry);
        }
      }
      if (Array.isArray(parsed.processedDates)) {
        for (const d of parsed.processedDates) processedDates.add(d);
      }
      return { processedDates, existingByDate };
    }
  } catch {
    // Missing or unreadable file; rely strictly on git log dates.
  }

  return { processedDates: new Set(), existingByDate: new Map() };
}

function classifyCommitCount(count, levels) {
  if (count <= 0) {
    return { level: levels.inactive.level, type: levels.inactive.type };
  }
  for (const key of ['low', 'medium', 'high', 'very-high']) {
    const meta = levels[key];
    if (count >= meta.minCount && count <= meta.maxCount) {
      return { level: meta.level, type: meta.type };
    }
  }
  return { level: levels['very-high'].level, type: levels['very-high'].type };
}

function buildFastImportRecord({
  branchRef,
  parentFromRef,
  authorName,
  authorEmail,
  timestampSec,
  message,
  files,
}) {
  const headerLines = [
    `commit ${branchRef}`,
    `author ${authorName} <${authorEmail}> ${timestampSec} +0000`,
    `committer ${authorName} <${authorEmail}> ${timestampSec} +0000`,
    `data ${Buffer.byteLength(message, 'utf8')}`,
    message,
  ];

  if (parentFromRef) {
    headerLines.push(`from ${parentFromRef}`);
  }

  const buffers = [Buffer.from(`${headerLines.join('\n')}\n`, 'utf8')];

  for (const file of files) {
    const contentBuf = Buffer.isBuffer(file.content)
      ? file.content
      : Buffer.from(String(file.content), 'utf8');
    const fileHeader = `M 100644 inline ${file.gitPath}\ndata ${contentBuf.length}\n`;
    buffers.push(Buffer.from(fileHeader, 'utf8'), contentBuf, Buffer.from('\n', 'utf8'));
  }

  return Buffer.concat(buffers);
}

/**
 * Creates real backdated Git commits matching `plan` using `git fast-import`.
 *
 * @param {object} options
 * @param {string} [options.repoPath]
 * @param {object} options.plan - Output from `generateContributionPlan`.
 * @param {'fill'|'append'} [options.mode='fill'] - 'fill' skips already processed dates; 'append' commits all active days in plan.
 * @param {boolean} [options.allowFuture=false]
 * @param {string} [options.heartbeatFile='data/heartbeat.txt']
 * @param {string} [options.dataFile='data/contributions.json']
 * @param {string} [options.commitTag='[status-gen]']
 */
export async function applyContributionCommits({
  repoPath = process.cwd(),
  plan,
  mode = 'fill',
  allowFuture = false,
  heartbeatFile,
  dataFile,
  commitTag,
} = {}) {
  if (!plan || !Array.isArray(plan.contributions)) {
    throw new Error('A valid contribution plan is required.');
  }

  const defaults = buildConfig();
  const resolvedHeartbeatRel = (heartbeatFile || defaults.paths.heartbeatFile).replace(/\\/g, '/');
  const resolvedDataRel = (dataFile || defaults.paths.dataFile).replace(/\\/g, '/');
  const tag = commitTag || defaults.commitTag;

  const status = await getRepoStatus(repoPath);
  if (!status.isRepo) {
    throw new Error(status.message || 'Target directory is not a Git repository.');
  }
  if (!status.identity.valid) {
    throw new Error(
      `Git identity is incomplete (missing: ${status.identity.missing.join(', ')}). Configure user.name and user.email first.`,
    );
  }
  if (status.isDetachedHead) {
    throw new Error('Cannot apply contribution commits on a detached HEAD. Checkout a branch first.');
  }
  if (status.inProgressOp) {
    throw new Error('Cannot apply contribution commits while a merge or rebase is in progress.');
  }

  const targetBranch = status.branch === 'HEAD (unborn)' ? 'main' : status.branch;
  const branchRef = `refs/heads/${targetBranch}`;

  const history = await getGeneratedRepoHistory(status.rootDir, tag);
  const { processedDates: trackedProcessedDates, existingByDate } = await loadPreviousPlanState(
    status.rootDir,
    resolvedDataRel,
    history.generatedCommits > 0,
  );
  const alreadyCoveredDates = new Set([...history.generatedDates, ...trackedProcessedDates]);

  const todayStr = getTodayUtcDate();
  const nowSec = Math.floor(Date.now() / 1000);
  const tsRng = createSeededRng(`${plan.seed}:timestamps:${nowSec}`);

  const candidateDays = [];
  const candidateByDate = new Map();
  let skippedExistingDays = 0;
  let skippedFutureDays = 0;

  for (const day of plan.contributions) {
    if (!allowFuture && day.date > todayStr) {
      skippedFutureDays += 1;
      continue;
    }
    if (mode === 'fill' && alreadyCoveredDates.has(day.date)) {
      skippedExistingDays += 1;
      continue;
    }
    candidateDays.push(day);
    candidateByDate.set(day.date, day);
  }

  const commitSpecs = [];
  let activeDaysApplied = 0;
  let inactiveDaysSkipped = 0;

  for (const day of candidateDays) {
    if (day.count <= 0) {
      inactiveDaysSkipped += 1;
      continue;
    }

    activeDaysApplied += 1;
    const timestamps = generateCommitTimestampsForDay(
      day.date,
      day.count,
      tsRng,
      nowSec,
      allowFuture,
    );

    for (let i = 0; i < timestamps.length; i += 1) {
      const ts = timestamps[i];
      const iso = new Date(ts * 1000).toISOString();
      commitSpecs.push({
        date: day.date,
        level: day.level,
        type: day.type,
        indexInDay: i + 1,
        dayTotal: day.count,
        timestampSec: ts,
        iso,
        message: `chore(status): activity ${day.date} (${i + 1}/${day.count}) ${tag}`,
      });
    }
  }

  if (commitSpecs.length === 0) {
    return {
      commitsCreated: 0,
      activeDaysApplied: 0,
      inactiveDaysSkipped,
      skippedExistingDays,
      skippedFutureDays,
      branch: targetBranch,
      alreadyUpToDate: candidateDays.length === 0,
      dataFilePath: path.resolve(status.rootDir, resolvedDataRel),
    };
  }

  const allProcessedDates = new Set(alreadyCoveredDates);
  for (const d of candidateDays) {
    allProcessedDates.add(d.date);
  }

  const levels = plan.levels || defaults.levels;
  const effectiveContributions = plan.contributions.map((day) => {
    const existingEntry = existingByDate.get(day.date);
    const priorGitCount = history.dateCommitCounts.get(day.date) || 0;
    const candidate = candidateByDate.get(day.date);

    if (candidate) {
      const totalCount = mode === 'append' ? priorGitCount + candidate.count : candidate.count;
      const classified = classifyCommitCount(totalCount, levels);
      return {
        date: day.date,
        count: totalCount,
        level: classified.level,
        type: classified.type,
        x: day.x,
        y: day.y,
      };
    }

    if (existingEntry) {
      const count = Math.max(existingEntry.count || 0, priorGitCount);
      const classified = classifyCommitCount(count, levels);
      return {
        date: day.date,
        count,
        level: classified.level,
        type: classified.type,
        x: day.x,
        y: day.y,
      };
    }

    const classified = classifyCommitCount(priorGitCount, levels);
    return {
      date: day.date,
      count: priorGitCount,
      level: classified.level,
      type: classified.type,
      x: day.x,
      y: day.y,
    };
  });

  const effectiveSummary = summarizeContributions(effectiveContributions);

  const updatedPlanPayload = {
    ...plan,
    simulated: false,
    mode: 'git',
    summary: effectiveSummary,
    contributions: effectiveContributions,
    appliedInLastRun: {
      commitsCreated: commitSpecs.length,
      activeDaysApplied,
      inactiveDaysSkipped,
      skippedExistingDays,
      mode,
      appliedAt: new Date().toISOString(),
    },
    processedDates: [...allProcessedDates].sort(),
  };
  const serializedPlan = `${JSON.stringify(updatedPlanPayload, null, 2)}\n`;

  const recordChunks = [];
  for (let i = 0; i < commitSpecs.length; i += 1) {
    const spec = commitSpecs[i];
    const isFirst = i === 0;
    const isLast = i === commitSpecs.length - 1;

    const files = [
      {
        gitPath: resolvedHeartbeatRel,
        content: `${spec.iso} | ${spec.date} | ${spec.indexInDay}/${spec.dayTotal} | level:${spec.level} (${spec.type}) | seed:${plan.seed}\n`,
      },
    ];

    if (isLast) {
      files.push({
        gitPath: resolvedDataRel,
        content: serializedPlan,
      });
    }

    recordChunks.push(
      buildFastImportRecord({
        branchRef,
        parentFromRef: isFirst && status.hasCommits ? `${branchRef}^0` : null,
        authorName: status.identity.name,
        authorEmail: status.identity.email,
        timestampSec: spec.timestampSec,
        message: spec.message,
        files,
      }),
    );
  }

  const importStream = Buffer.concat(recordChunks);
  const importRes = await runGitProcess(['fast-import', '--quiet'], {
    cwd: status.rootDir,
    input: importStream,
  });

  if (importRes.code !== 0) {
    throw new Error(`git fast-import failed (exit ${importRes.code}): ${importRes.stderr.trim()}`);
  }

  // Sync only the files written by fast-import into index and working tree so any
  // unrelated uncommitted user edits remain untouched.
  const syncRes = await runGitProcess(
    ['checkout', 'HEAD', '--', resolvedHeartbeatRel, resolvedDataRel],
    { cwd: status.rootDir },
  );

  if (syncRes.code !== 0) {
    throw new Error(`Failed to sync working files after fast-import: ${syncRes.stderr.trim()}`);
  }

  const headRes = await runGitProcess(['rev-parse', 'HEAD'], { cwd: status.rootDir });

  return {
    commitsCreated: commitSpecs.length,
    activeDaysApplied,
    inactiveDaysSkipped,
    skippedExistingDays,
    skippedFutureDays,
    branch: targetBranch,
    headCommit: headRes.stdout.trim(),
    alreadyUpToDate: false,
    dataFilePath: path.resolve(status.rootDir, resolvedDataRel),
    heartbeatFilePath: path.resolve(status.rootDir, resolvedHeartbeatRel),
  };
}

/**
 * Stages and commits working-tree changes using the current system timestamp.
 * Uses `STATUS_SKIP_HOOK=1` when `skipHook` is true so callers can manage calendar generation explicitly.
 *
 * @param {object} options
 * @param {string} [options.repoPath]
 * @param {string} options.message
 * @param {string[]} [options.files=['.']]
 * @param {boolean} [options.skipHook=false]
 */
export async function commitWorkingChanges({
  repoPath = process.cwd(),
  message,
  files = ['.'],
  skipHook = false,
} = {}) {
  if (typeof message !== 'string' || message.trim().length === 0) {
    throw new Error('Commit message must be a non-empty string.');
  }

  const repoStatus = await getRepoStatus(repoPath);
  if (!repoStatus.isRepo) {
    throw new Error(repoStatus.message || 'Target directory is not a Git repository.');
  }
  if (!repoStatus.identity.valid) {
    throw new Error(
      `Git identity is incomplete (missing: ${repoStatus.identity.missing.join(', ')}). Configure user.name and user.email first.`,
    );
  }

  const git = createGitClient(repoStatus.rootDir);
  await git.add(files);

  const postStageStatus = await git.status();
  if (postStageStatus.staged.length === 0 && postStageStatus.isClean()) {
    return {
      committed: false,
      reason: 'Working tree is already clean.',
    };
  }
  if (postStageStatus.staged.length === 0) {
    return {
      committed: false,
      reason: 'No staged changes to commit.',
    };
  }

  const commitArgs = ['commit', '-m', message.trim()];
  const res = await runGitProcess(commitArgs, {
    cwd: repoStatus.rootDir,
    env: skipHook ? { STATUS_SKIP_HOOK: '1' } : undefined,
  });

  if (res.code !== 0) {
    throw new Error(`git commit failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }

  const afterStatus = await getRepoStatus(repoStatus.rootDir);

  return {
    committed: true,
    commitHash: afterStatus.latestCommit?.hash || '',
    branch: afterStatus.branch,
    message: message.trim(),
    timestamp: moment.utc().toISOString(),
  };
}

/**
 * Backwards-compatible wrapper that throws if there are no changes to commit.
 */
export async function commitGenuineChanges(options = {}) {
  const res = await commitWorkingChanges(options);
  if (!res.committed) {
    throw new Error(res.reason || 'No genuine project changes found to commit.');
  }
  return res;
}

/**
 * Pushes committed history to a configured remote after confirmation (or `confirm: true`).
 * Automatically chunks large commit batches (`> maxCommitsPerPush`, default 750) so GitHub's
 * 1,000-commit-per-push contribution indexer processes every single commit.
 *
 * @param {object} options
 * @param {string} [options.repoPath]
 * @param {string} [options.remote='origin']
 * @param {string} [options.branch]
 * @param {number} [options.maxCommitsPerPush=750]
 * @param {boolean | ((details: object) => Promise<boolean>|boolean)} options.confirm
 */
export async function pushChanges({
  repoPath = process.cwd(),
  remote = 'origin',
  branch,
  maxCommitsPerPush = 750,
  confirm,
} = {}) {
  const repoStatus = await getRepoStatus(repoPath);
  if (!repoStatus.isRepo) {
    throw new Error(repoStatus.message || 'Target directory is not a Git repository.');
  }
  if (!repoStatus.hasCommits) {
    throw new Error('Cannot push: repository has no commits yet.');
  }

  const targetRemote = repoStatus.remotes.find((r) => r.name === remote);
  if (!targetRemote) {
    throw new Error(
      `Remote "${remote}" is not configured. Add it first, e.g.: git remote add ${remote} https://github.com/sridhantDalai/status.git`,
    );
  }

  const targetBranch = branch || repoStatus.branch;
  if (!targetBranch || targetBranch.startsWith('HEAD')) {
    throw new Error('Cannot determine a valid branch name to push.');
  }

  const details = {
    remote,
    remoteUrl: targetRemote.pushUrl || targetRemote.fetchUrl,
    branch: targetBranch,
    latestCommit: repoStatus.latestCommit,
  };

  let approved = false;
  if (typeof confirm === 'function') {
    approved = (await confirm(details)) === true;
  } else if (confirm === true) {
    approved = true;
  }

  if (!approved) {
    return {
      pushed: false,
      cancelled: true,
      ...details,
      reason: 'Push aborted: explicit confirmation was not granted.',
    };
  }

  const git = createGitClient(repoStatus.rootDir);
  const chunkLimit = Number.isInteger(maxCommitsPerPush) && maxCommitsPerPush > 0
    ? maxCommitsPerPush
    : 750;

  let unpushedHashes = [];
  const lsRes = await runGitProcess(['ls-remote', '--heads', remote, targetBranch], {
    cwd: repoStatus.rootDir,
  });
  const remoteLine = lsRes.code === 0 ? lsRes.stdout.trim().split(/\r?\n/)[0] : '';
  const remoteTipSha = remoteLine ? remoteLine.split(/\s+/)[0] : '';

  if (remoteTipSha) {
    const hasTip = await runGitProcess(['cat-file', '-e', `${remoteTipSha}^{commit}`], {
      cwd: repoStatus.rootDir,
    });
    if (hasTip.code === 0) {
      const revRes = await runGitProcess(
        ['rev-list', '--reverse', `${remoteTipSha}..HEAD`],
        { cwd: repoStatus.rootDir },
      );
      if (revRes.code === 0) {
        unpushedHashes = revRes.stdout.split(/\r?\n/).filter(Boolean);
      }
    }
  } else {
    const revRes = await runGitProcess(['rev-list', '--reverse', 'HEAD'], {
      cwd: repoStatus.rootDir,
    });
    if (revRes.code === 0) {
      unpushedHashes = revRes.stdout.split(/\r?\n/).filter(Boolean);
    }
  }

  let chunksPushed = 0;
  if (unpushedHashes.length > chunkLimit) {
    for (let endIdx = chunkLimit - 1; endIdx < unpushedHashes.length - 1; endIdx += chunkLimit) {
      const chunkSha = unpushedHashes[endIdx];
      await git.push([remote, `${chunkSha}:refs/heads/${targetBranch}`]);
      chunksPushed += 1;
    }
  }

  const pushResult = await git.push(['-u', remote, targetBranch]);
  chunksPushed += 1;

  return {
    pushed: true,
    cancelled: false,
    ...details,
    commitsPushed: unpushedHashes.length,
    chunksPushed,
    result: pushResult,
  };
}
