import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import moment from 'moment';
import simpleGit from 'simple-git';

import { buildConfig, ACTIVITY_TYPES } from '../src/config.js';
import { generateContributionPattern } from '../src/randomizer.js';
import { buildCalendarGrid, getYearMetadata, mapActivitiesToCalendar } from '../src/calendar.js';
import { generateSimulatedCalendar, saveContributionsJson, loadContributionsJson } from '../src/generator.js';
import { getRepoStatus, verifyGitIdentity, commitGenuineChanges, pushChanges } from '../src/gitManager.js';

test('calendar metadata handles standard years, leap years, starting weekdays, and 52-54 week layouts', () => {
  const y2026 = getYearMetadata(2026);
  assert.equal(y2026.isLeapYear, false);
  assert.equal(y2026.totalDays, 365);
  assert.equal(y2026.startWeekday, 4); // Thursday
  assert.equal(y2026.totalWeeks, 53);

  const y2024 = getYearMetadata(2024);
  assert.equal(y2024.isLeapYear, true);
  assert.equal(y2024.totalDays, 366);
  assert.equal(y2024.startWeekday, 1); // Monday
  assert.equal(y2024.totalWeeks, 53);

  // 2028 is a leap year starting on Saturday -> spans 54 week columns (x: 0..53)
  const y2028 = getYearMetadata(2028);
  assert.equal(y2028.isLeapYear, true);
  assert.equal(y2028.totalDays, 366);
  assert.equal(y2028.startWeekday, 6); // Saturday
  assert.equal(y2028.totalWeeks, 54);

  const { cells } = buildCalendarGrid(2024);
  assert.ok(cells.some((c) => c.date === '2024-02-29'));

  // Verify every cell has a unique (x, y) coordinate matching its UTC weekday
  const seenCoords = new Set();
  for (const cell of cells) {
    const coordKey = `${cell.x},${cell.y}`;
    assert.equal(seenCoords.has(coordKey), false, `Duplicate coordinate ${coordKey}`);
    seenCoords.add(coordKey);
    assert.equal(cell.y, moment.utc(cell.date, 'YYYY-MM-DD', true).day());
    assert.ok(cell.x >= 0 && cell.x < y2024.totalWeeks);
  }
});

test('seeded randomizer is reproducible and produces distinct calendars for different seeds', () => {
  const calA1 = generateSimulatedCalendar({ seed: 'alpha-seed', year: 2026 });
  const calA2 = generateSimulatedCalendar({ seed: 'alpha-seed', year: 2026 });
  const calB = generateSimulatedCalendar({ seed: 'beta-seed', year: 2026 });

  assert.deepEqual(calA1.contributions, calA2.contributions);
  assert.notDeepEqual(calA1.contributions, calB.contributions);
  assert.equal(calA1.simulated, true);
});

test('weighted distribution averages match configured 30/30/22/14/4 probabilities with organic clusters and gaps', () => {
  const totals = Object.fromEntries(ACTIVITY_TYPES.map((t) => [t, 0]));
  const sampleSeeds = 80;
  let totalDaysObserved = 0;

  for (let i = 0; i < sampleSeeds; i += 1) {
    const config = buildConfig({ seed: `distribution-test-${i}`, year: 2026 });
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

  // Expect observed means across 80 years (~29,200 days) to match configured probabilities within +-2.5%
  assert.ok(Math.abs(shares.inactive - 0.30) < 0.025, `inactive share was ${shares.inactive}`);
  assert.ok(Math.abs(shares.low - 0.30) < 0.025, `low share was ${shares.low}`);
  assert.ok(Math.abs(shares.medium - 0.22) < 0.025, `medium share was ${shares.medium}`);
  assert.ok(Math.abs(shares.high - 0.14) < 0.025, `high share was ${shares.high}`);
  assert.ok(Math.abs(shares['very-high'] - 0.04) < 0.015, `very-high share was ${shares['very-high']}`);

  // Single-year organic pattern check: has both gaps >= 2d and streaks >= 2d, and no identical adjacent weeks
  const single = generateSimulatedCalendar({ seed: 'organic-check-2026', year: 2026 });
  assert.ok(single.summary.longestInactiveStreak >= 2);
  assert.ok(single.summary.longestActiveStreak >= 2);

  const byWeek = new Map();
  for (const c of single.contributions) {
    if (!byWeek.has(c.x)) byWeek.set(c.x, []);
    byWeek.get(c.x).push(c.count);
  }
  const fullWeeks = [...byWeek.values()].filter((w) => w.length === 7).map((w) => w.join(','));
  const uniqueWeeks = new Set(fullWeeks);
  assert.ok(uniqueWeeks.size > fullWeeks.length * 0.9, 'Weeks should not repeat uniform patterns');
});

test('calendar JSON round-trip and mapActivitiesToCalendar validation', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-sim-'));
  try {
    const outPath = path.join(tempDir, 'contributions.json');
    const dataset = generateSimulatedCalendar({ seed: 'json-roundtrip', year: 2026 });
    await saveContributionsJson(dataset, outPath);
    const loaded = await loadContributionsJson(outPath);

    assert.equal(loaded.seed, 'json-roundtrip');
    assert.equal(loaded.contributions.length, 365);

    assert.throws(() => mapActivitiesToCalendar(2026, []), /does not match days in 2026/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('gitManager inspects non-repo, validates identity, commits genuine changes, and enforces push confirmation', async () => {
  const nonRepoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-nonrepo-'));
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-repo-'));
  const bareRemoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'status-remote-'));

  try {
    // 1. Non-repo check
    const nonRepoStatus = await getRepoStatus(nonRepoDir);
    assert.equal(nonRepoStatus.isRepo, false);

    // 2. Initialize local repo and bare remote
    const git = simpleGit(repoDir);
    await git.init(['-b', 'main']);
    await git.addConfig('user.name', 'Test User');
    await git.addConfig('user.email', 'test@example.com');
    await simpleGit(bareRemoteDir).init(true, ['-b', 'main']);
    await git.addRemote('origin', bareRemoteDir);

    const identity = await verifyGitIdentity(repoDir);
    assert.equal(identity.valid, true);
    assert.equal(identity.name, 'Test User');

    const unbornStatus = await getRepoStatus(repoDir);
    assert.equal(unbornStatus.isRepo, true);
    assert.equal(unbornStatus.hasCommits, false);

    // 3. Refuse empty commit or missing message
    await assert.rejects(
      () => commitGenuineChanges({ repoPath: repoDir, message: '   ' }),
      /Commit message must be a non-empty string/,
    );
    await assert.rejects(
      () => commitGenuineChanges({ repoPath: repoDir, message: 'Nothing changed' }),
      /No genuine project changes/,
    );

    // 4. Commit a real file with current timestamp
    await fs.writeFile(path.join(repoDir, 'README.md'), '# Genuine change\n', 'utf8');
    const beforeMs = Date.now();
    const commitRes = await commitGenuineChanges({
      repoPath: repoDir,
      message: 'Add genuine README file',
    });
    assert.ok(commitRes.commitHash);

    const afterStatus = await getRepoStatus(repoDir);
    assert.equal(afterStatus.hasCommits, true);
    assert.equal(afterStatus.workingTree.isClean, true);
    const commitEpochMs = Date.parse(afterStatus.latestCommit.date);
    assert.ok(Math.abs(commitEpochMs - beforeMs) < 60_000, 'Commit timestamp must reflect current real time');

    // 5. Push confirmation gate
    const cancelledPush = await pushChanges({
      repoPath: repoDir,
      remote: 'origin',
      confirm: false,
    });
    assert.equal(cancelledPush.pushed, false);
    assert.equal(cancelledPush.cancelled, true);

    const confirmedPush = await pushChanges({
      repoPath: repoDir,
      remote: 'origin',
      confirm: async () => true,
    });
    assert.equal(confirmedPush.pushed, true);
  } finally {
    await fs.rm(nonRepoDir, { recursive: true, force: true });
    await fs.rm(repoDir, { recursive: true, force: true });
    await fs.rm(bareRemoteDir, { recursive: true, force: true });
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
    assert.ok(html.includes('Simulated Preview'));
    assert.ok(html.includes('calendarGrid'));

    const dataRes = await fetch(`${url}data/contributions.json`);
    assert.equal(dataRes.status, 200);
    const data = await dataRes.json();
    assert.equal(data.simulated, true);
    assert.ok(Array.isArray(data.contributions));
  } finally {
    child.kill();
  }
});
