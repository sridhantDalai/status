import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import moment from 'moment';
import simpleGit from 'simple-git';

import { buildConfig, ACTIVITY_TYPES } from '../src/config.js';
import {
  generateContributionPattern,
  generateCommitTimestampsForDay,
  createSeededRng,
} from '../src/randomizer.js';
import {
  buildCalendarGrid,
  getDefaultRollingRange,
  getTodayUtcDate,
  getYearMetadata,
  mapActivitiesToCalendar,
  resolveDateRange,
} from '../src/calendar.js';
import {
  generateContributionPlan,
  saveContributionsJson,
  loadContributionsJson,
} from '../src/generator.js';
import {
  applyContributionCommits,
  commitWorkingChanges,
  getGeneratedRepoHistory,
  getRepoStatus,
  pushChanges,
  verifyGitIdentity,
} from '../src/gitManager.js';

test('calendar metadata handles rolling 52-week window, leap years, and future-date clamping', () => {
  const fixedNow = moment.utc('2026-12-18T08:30:00Z');
  const rolling = getDefaultRollingRange(52, fixedNow);
  assert.equal(rolling.startDate, '2025-12-14'); // Sunday 52 weeks earlier
  assert.equal(rolling.endDate, '2026-12-18');
  assert.equal(moment.utc(rolling.startDate).day(), 0);

  const y2026 = getYearMetadata(2026);
  assert.equal(y2026.isLeapYear, false);
  assert.equal(y2026.totalDays, 365);
  assert.equal(y2026.startWeekday, 4);
  assert.equal(y2026.totalWeeks, 53);

  const y2024 = getYearMetadata(2024);
  assert.equal(y2024.isLeapYear, true);
  assert.equal(y2024.totalDays, 366);
  assert.equal(y2024.startWeekday, 1);

  const y2028 = getYearMetadata(2028);
  assert.equal(y2028.totalWeeks, 54);

  const clampedYear = resolveDateRange({ year: 2026, allowFuture: false }, fixedNow);
  assert.equal(clampedYear.startDate, '2026-01-01');
  assert.equal(clampedYear.endDate, '2026-12-18');

  assert.throws(
    () => resolveDateRange({ year: 2099, allowFuture: false }, fixedNow),
    /starts in the future/,
  );

  const { cells } = buildCalendarGrid(2024);
  assert.ok(cells.some((c) => c.date === '2024-02-29'));
  const seenCoords = new Set();
  for (const cell of cells) {
    const key = `${cell.x},${cell.y}`;
    assert.equal(seenCoords.has(key), false);
    seenCoords.add(key);
    assert.equal(cell.y, moment.utc(cell.date, 'YYYY-MM-DD', true).day());
  }
});

test('randomizer produces truly random plans by default and deterministic plans with explicit seed', () => {
  const randomPlanA = generateContributionPlan({ days: 60 });
  const randomPlanB = generateContributionPlan({ days: 60 });
  assert.equal(randomPlanA.seedIsRandom, true);
  assert.notEqual(randomPlanA.seed, randomPlanB.seed);
  assert.notDeepEqual(randomPlanA.contributions, randomPlanB.contributions);

  const detA = generateContributionPlan({ seed: 'fixed-seed-1', year: 2025 });
  const detB = generateContributionPlan({ seed: 'fixed-seed-1', year: 2025 });
  assert.equal(detA.seedIsRandom, false);
  assert.deepEqual(detA.contributions, detB.contributions);

  const scaled = generateContributionPlan({ seed: 'fixed-seed-1', year: 2025, scale: 3 });
  assert.equal(scaled.levels['very-high'].minCount, 18);
  assert.equal(scaled.levels['very-high'].maxCount, 24);
  assert.ok(scaled.summary.totalContributions > detA.summary.totalContributions * 2);
});

test('weighted distribution covers skipped days and all 4 green intensity levels cleanly', () => {
  const totals = Object.fromEntries(ACTIVITY_TYPES.map((t) => [t, 0]));
  const sampleSeeds = 80;
  let totalDaysObserved = 0;

  for (let i = 0; i < sampleSeeds; i += 1) {
    const config = buildConfig({ seed: `dist-${i}`, days: 365 });
    const pattern = generateContributionPattern(365, config);
    assert.equal(pattern.length, 365);

    for (const day of pattern) {
      totals[day.type] = (totals[day.type] || 0) + 1;
      const bounds = config.levels[day.type];
      assert.equal(day.level, bounds.level);
      assert.ok(day.count >= bounds.minCount && day.count <= bounds.maxCount);
    }
    totalDaysObserved += pattern.length;
  }

  const shares = Object.fromEntries(
    ACTIVITY_TYPES.map((t) => [t, totals[t] / totalDaysObserved]),
  );

  assert.ok(Math.abs(shares.inactive - 0.30) < 0.025, `inactive share: ${shares.inactive}`);
  assert.ok(Math.abs(shares.low - 0.24) < 0.025, `low share: ${shares.low}`);
  assert.ok(Math.abs(shares.medium - 0.22) < 0.025, `medium share: ${shares.medium}`);
  assert.ok(Math.abs(shares.high - 0.14) < 0.025, `high share: ${shares.high}`);
  assert.ok(Math.abs(shares['very-high'] - 0.10) < 0.02, `very-high share: ${shares['very-high']}`);

  const singleYear = generateContributionPlan({ seed: 'single-check', days: 365 });
  const presentLevels = new Set(singleYear.contributions.map((c) => c.level));
  for (const lvl of [0, 1, 2, 3, 4]) {
    assert.ok(presentLevels.has(lvl), `Expected level ${lvl} to appear in single year`);
  }
});

test('commit timestamps stay timezone-safe and strictly <= now for today', () => {
  const rng = createSeededRng('ts-test');
  const pastTs = generateCommitTimestampsForDay('2026-05-15', 8, rng, Math.floor(Date.now() / 1000));
  assert.equal(pastTs.length, 8);
  for (let i = 0; i < pastTs.length; i += 1) {
    const d = new Date(pastTs[i] * 1000);
    assert.equal(d.toISOString().slice(0, 10), '2026-05-15');
    assert.ok(d.getUTCHours() >= 9 && d.getUTCHours() <= 15);
    if (i > 0) assert.ok(pastTs[i] >= pastTs[i - 1]);
  }

  const todayStr = getTodayUtcDate();
  const nowSec = Math.floor(Date.parse(`${todayStr}T06:00:00Z`) / 1000);
  const todayTs = generateCommitTimestampsForDay(todayStr, 12, rng, nowSec, false);
  assert.equal(todayTs.length, 12);
  for (const ts of todayTs) {
    assert.ok(ts <= nowSec - 30, `Timestamp ${ts} exceeded safe ceiling ${nowSec - 30}`);
  }
});

test('applyContributionCommits creates real backdated commits, supports fill/append, preserves dirty files, and pushes to remote', async () => {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-git-'));
  const bareRemoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-bare-'));

  try {
    const git = simpleGit(repoDir);
    await git.init(['-b', 'main']);
    await git.addConfig('user.name', 'Test User');
    await git.addConfig('user.email', 'test@example.com');
    await simpleGit(bareRemoteDir).init(true, ['-b', 'main']);
    await git.addRemote('origin', bareRemoteDir);

    const identity = await verifyGitIdentity(repoDir);
    assert.equal(identity.valid, true);

    // 1. Create initial commit
    await fs.writeFile(path.join(repoDir, 'README.md'), '# Initial\n', 'utf8');
    const initCommit = await commitWorkingChanges({
      repoPath: repoDir,
      message: 'Initial project commit',
      skipHook: true,
    });
    assert.equal(initCommit.committed, true);

    // 2. Keep an unrelated dirty file to ensure fast-import sync does not touch it
    await fs.writeFile(path.join(repoDir, 'notes.tmp'), 'keep-me-untouched\n', 'utf8');

    // 3. Apply a 45-day randomized contribution plan
    const plan = generateContributionPlan({ seed: 'repo-integration-1', days: 45 });
    const applyRes = await applyContributionCommits({
      repoPath: repoDir,
      plan,
      mode: 'fill',
    });

    assert.equal(applyRes.commitsCreated, plan.summary.totalContributions);
    assert.ok(applyRes.commitsCreated > 0);
    assert.ok(applyRes.inactiveDaysSkipped > 0);

    // Unrelated dirty file must still exist intact
    const dirtyContent = await fs.readFile(path.join(repoDir, 'notes.tmp'), 'utf8');
    assert.equal(dirtyContent, 'keep-me-untouched\n');
    await fs.rm(path.join(repoDir, 'notes.tmp'));

    // Verify git fsck passes cleanly
    const fsck = spawnSync('git', ['fsck', '--full'], { cwd: repoDir, encoding: 'utf8' });
    assert.equal(fsck.status, 0, `git fsck failed: ${fsck.stderr}`);

    // Verify exact commit count in git log
    const history = await getGeneratedRepoHistory(repoDir);
    assert.equal(history.totalCommits, 1 + applyRes.commitsCreated);
    assert.equal(history.generatedCommits, applyRes.commitsCreated);

    for (const day of plan.contributions) {
      assert.equal(history.dateCommitCounts.get(day.date) || 0, day.count);
    }

    // 4. Fill mode again on same range must be idempotent (0 new commits)
    const fillAgain = await applyContributionCommits({
      repoPath: repoDir,
      plan: generateContributionPlan({ seed: 'repo-integration-2', days: 45 }),
      mode: 'fill',
    });
    assert.equal(fillAgain.commitsCreated, 0);
    assert.equal(fillAgain.alreadyUpToDate, true);

    // 5. Append mode adds commits onto existing dates
    const appendPlan = generateContributionPlan({ seed: 'repo-append-1', days: 10 });
    const appendRes = await applyContributionCommits({
      repoPath: repoDir,
      plan: appendPlan,
      mode: 'append',
    });
    assert.equal(appendRes.commitsCreated, appendPlan.summary.totalContributions);

    // 6. Push to bare remote using chunked batches and verify remote received all commits
    const pushRes = await pushChanges({
      repoPath: repoDir,
      remote: 'origin',
      maxCommitsPerPush: 30,
      confirm: true,
    });
    assert.equal(pushRes.pushed, true);
    assert.ok(pushRes.chunksPushed >= 2, `Expected chunked push, got ${pushRes.chunksPushed} chunk(s)`);

    const remoteCount = spawnSync('git', ['rev-list', '--count', 'main'], {
      cwd: bareRemoteDir,
      encoding: 'utf8',
    });
    assert.equal(remoteCount.status, 0);
    assert.equal(
      Number(remoteCount.stdout.trim()),
      1 + applyRes.commitsCreated + appendRes.commitsCreated,
    );
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
    await fs.rm(bareRemoteDir, { recursive: true, force: true });
  }
});

test('applyContributionCommits works on an unborn repository and JSON round-trip works', async () => {
  const unbornDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-unborn-'));
  try {
    const git = simpleGit(unbornDir);
    await git.init(['-b', 'main']);
    await git.addConfig('user.name', 'Unborn Tester');
    await git.addConfig('user.email', 'unborn@example.com');

    const plan = generateContributionPlan({ seed: 'unborn-seed', days: 20 });
    const res = await applyContributionCommits({ repoPath: unbornDir, plan });
    assert.equal(res.commitsCreated, plan.summary.totalContributions);

    const status = await getRepoStatus(unbornDir);
    assert.equal(status.hasCommits, true);
    assert.equal(status.workingTree.isClean, true);

    const loaded = await loadContributionsJson(res.dataFilePath);
    assert.equal(loaded.simulated, false);
    assert.equal(loaded.summary.totalContributions, res.commitsCreated);

    const tmpOut = path.join(unbornDir, 'custom.json');
    await saveContributionsJson(plan, tmpOut);
    const reloaded = await loadContributionsJson(tmpOut);
    assert.equal(reloaded.seed, 'unborn-seed');

    assert.throws(() => mapActivitiesToCalendar(2026, []), /does not match days in 2026/);
  } finally {
    await fs.rm(unbornDir, { recursive: true, force: true });
  }
});

test('post-commit hook automatically fills missing randomized commits on git commit without recursion', async () => {
  const hookRepoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-hook-'));
  const projectRoot = process.cwd();

  try {
    const git = simpleGit(hookRepoDir);
    await git.init(['-b', 'main']);
    await git.addConfig('user.name', 'Hook User');
    await git.addConfig('user.email', 'hook@example.com');

    for (const dir of ['src', 'scripts', '.githooks']) {
      await fs.cp(path.join(projectRoot, dir), path.join(hookRepoDir, dir), { recursive: true });
    }
    await fs.copyFile(path.join(projectRoot, 'package.json'), path.join(hookRepoDir, 'package.json'));
    await fs.symlink(
      path.join(projectRoot, 'node_modules'),
      path.join(hookRepoDir, 'node_modules'),
      'junction',
    );

    const hookInstall = spawnSync(process.execPath, ['scripts/hooks.js', 'install'], {
      cwd: hookRepoDir,
      encoding: 'utf8',
    });
    assert.equal(hookInstall.status, 0, `hook install failed: ${hookInstall.stderr}`);

    await git.add(['.']);
    const commit1 = spawnSync('git', ['commit', '-m', 'First commit triggering hook'], {
      cwd: hookRepoDir,
      encoding: 'utf8',
    });
    assert.equal(commit1.status, 0, `git commit failed: ${commit1.stderr}`);

    const afterFirst = await getGeneratedRepoHistory(hookRepoDir);
    assert.ok(afterFirst.generatedCommits > 50, `Expected hook to generate full rolling history, got ${afterFirst.generatedCommits}`);

    // Second commit on the same day should be a clean idempotent no-op from the hook
    await fs.writeFile(path.join(hookRepoDir, 'extra.txt'), 'hello\n', 'utf8');
    await git.add(['extra.txt']);
    const commit2 = spawnSync('git', ['commit', '-m', 'Second commit'], {
      cwd: hookRepoDir,
      encoding: 'utf8',
    });
    assert.equal(commit2.status, 0, `second git commit failed: ${commit2.stderr}`);

    const afterSecond = await getGeneratedRepoHistory(hookRepoDir);
    assert.equal(afterSecond.generatedCommits, afterFirst.generatedCommits);
    assert.equal(afterSecond.totalCommits, afterFirst.totalCommits + 1);
  } finally {
    await fs.rm(hookRepoDir, { recursive: true, force: true });
  }
});

test('preview server serves HTML and contributions.json cleanly', async () => {
  const child = spawn(process.execPath, ['scripts/preview.js', '--no-open', '--port', '4199'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Preview server startup timed out')), 5000);
      let stdoutBuf = '';
      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString();
        const match = stdoutBuf.match(/http:\/\/127\.0\.0\.1:\d+\//);
        if (match) {
          clearTimeout(timeout);
          resolve(match[0]);
        }
      });
      child.stderr.on('data', (chunk) => {
        clearTimeout(timeout);
        reject(new Error(chunk.toString()));
      });
      child.on('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Preview server exited unexpectedly with code ${code}`));
      });
    });

    const htmlRes = await fetch(url);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('GitHub Contribution Calendar'));
    assert.ok(html.includes('calendarGrid'));

    const dataRes = await fetch(`${url}data/contributions.json`);
    assert.equal(dataRes.status, 200);
    const data = await dataRes.json();
    assert.ok(Array.isArray(data.contributions));
  } finally {
    child.kill();
  }
});
