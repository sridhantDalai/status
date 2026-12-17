import path from 'node:path';
import moment from 'moment';
import simpleGit from 'simple-git';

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
 * Reads a git config value safely (local or global), returning null if unset.
 *
 * @param {import('simple-git').SimpleGit} git
 * @param {string} key
 * @returns {Promise<string|null>}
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
    // Unborn HEAD (fresh `git init` with zero commits) throws on `git log`.
    hasCommits = false;
  }

  return {
    isRepo: true,
    repoPath: resolvedPath,
    rootDir,
    branch: status.current || 'HEAD (unborn)',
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
 * Stages and commits genuine working-tree changes using the current real system date.
 * Never fabricates historical dates, empty commits, or artificial activity.
 *
 * @param {object} options
 * @param {string} [options.repoPath]
 * @param {string} options.message - Commit message describing real changes.
 * @param {string[]} [options.files=['.']] - Paths to stage.
 */
export async function commitGenuineChanges({
  repoPath = process.cwd(),
  message,
  files = ['.'],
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

  const git = createGitClient(repoPath);
  await git.add(files);

  const postStageStatus = await git.status();
  if (postStageStatus.staged.length === 0 && postStageStatus.isClean()) {
    throw new Error('No genuine project changes found to commit.');
  }
  if (postStageStatus.staged.length === 0) {
    throw new Error('No staged changes to commit after adding specified paths.');
  }

  // Strictly create a genuine current-date commit (no --date, no --amend, no --allow-empty).
  const result = await git.commit(message.trim());

  return {
    commitHash: result.commit,
    branch: result.branch,
    message: message.trim(),
    summary: result.summary,
    timestamp: moment.utc().toISOString(),
  };
}

/**
 * Pushes existing committed history to a configured remote ONLY after explicit confirmation.
 * Never uses `--force` and never overwrites remote history.
 *
 * @param {object} options
 * @param {string} [options.repoPath]
 * @param {string} [options.remote='origin']
 * @param {string} [options.branch]
 * @param {boolean | ((details: { remote: string, remoteUrl: string, branch: string, latestCommit: object }) => Promise<boolean>|boolean)} options.confirm
 */
export async function pushChanges({
  repoPath = process.cwd(),
  remote = 'origin',
  branch,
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

  const git = createGitClient(repoPath);
  const pushResult = await git.push(['-u', remote, targetBranch]);

  return {
    pushed: true,
    cancelled: false,
    ...details,
    result: pushResult,
  };
}
