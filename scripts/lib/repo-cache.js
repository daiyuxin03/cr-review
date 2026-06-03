const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ensureDir, toSafePathSegment } = require('./utils/fs-json');
const { runCommand } = require('./utils/run-command');

const repoLocks = new Map();

function isWindowsPlatform() {
 return process.platform === 'win32'
}

function buildCompactKey(parts = []) {
 const normalizedParts = Array.isArray(parts) ? parts.filter((item) => Boolean(item)) : []

 return crypto
 .createHash('sha1')
 .update(normalizedParts.join('::'))
 .digest('hex')
 .slice(0, 12)
}

function buildCompactRepoSegment(origin, projectPath) {
 const normalizedProjectPath = typeof projectPath === 'string' ? projectPath : ''
 const projectSegments = normalizedProjectPath
 .split('/')
 .map(toSafePathSegment)
 .filter(Boolean)
 const repoName = projectSegments.length ? projectSegments[projectSegments.length - 1] : 'repo'
 const compactKey = buildCompactKey([origin, normalizedProjectPath])

 return repoName + '_' + compactKey
}

function buildRepoCachePath(config, origin, projectPath) {
 const url = new URL(origin)
 const hostSegment = toSafePathSegment(url.host)
 const normalizedProjectPath = typeof projectPath === 'string' ? projectPath : ''

 if (isWindowsPlatform()) {
 return path.join(
 config.reviewRuntime.repoCacheDir,
 hostSegment,
 buildCompactRepoSegment(origin, normalizedProjectPath)
 )
 }

 return path.join(
 config.reviewRuntime.repoCacheDir,
 hostSegment,
 ...normalizedProjectPath.split('/').map(toSafePathSegment)
 )
}

function pickCloneUrl(config, projectInfo) {
    if (config.reviewRuntime.preferredCloneProtocol === 'ssh' && projectInfo.ssh_url_to_repo && !config.reviewRuntime.gitlabToken) {
        return projectInfo.ssh_url_to_repo;
    }

    if (config.reviewRuntime.preferredCloneProtocol === 'https' && projectInfo.http_url_to_repo) {
        return projectInfo.http_url_to_repo;
    }

    if (config.reviewRuntime.gitlabToken && projectInfo.http_url_to_repo) {
        return projectInfo.http_url_to_repo;
    }

    return projectInfo.http_url_to_repo || projectInfo.ssh_url_to_repo;
}

function isHttpsGitUrl(remoteUrl) {
    return /^https:\/\//i.test(String(remoteUrl || ''));
}

function buildGitAuthArgs(config, remoteUrl) {
    if (!config.reviewRuntime.gitlabToken || !isHttpsGitUrl(remoteUrl)) {
        return [];
    }

    const targetUrl = new URL(remoteUrl);
    const basicToken = Buffer.from(`oauth2:${config.reviewRuntime.gitlabToken}`).toString('base64');

    return [
        '-c',
        `http.${targetUrl.origin}/.extraheader=AUTHORIZATION: Basic ${basicToken}`
    ];
}

function runGit(config, args = [], options = {}) {
 const commandArgs = []
 const authArgs = buildGitAuthArgs(config, options.remoteUrl)

 if (isWindowsPlatform()) {
 commandArgs.push('-c')
 commandArgs.push('core.longpaths=true')
 }

 return runCommand('git', [
 ...commandArgs,
 ...authArgs,
 ...args
 ], {
 cwd: options.cwd
 })
}

function sleep(timeoutMs) {
    return new Promise((resolve) => {
        setTimeout(resolve, timeoutMs);
    });
}

function buildRepoLockPath(config, lockKey) {
    const hash = crypto.createHash('sha1').update(lockKey).digest('hex');
    return path.join(
        config.reviewRuntime.dataDir,
        config.reviewRuntime.lockDirName || 'locks',
        hash
    );
}

function normalizePid(value) {
    const pid = Number(value);

    if (!Number.isInteger(pid) || pid <= 0) {
        return 0;
    }

    return pid;
}

function isProcessAlive(pid) {
    const normalizedPid = normalizePid(pid);

    if (!normalizedPid) {
        return false;
    }

    try {
        process.kill(normalizedPid, 0);
        return true;
    } catch (error) {
        return error && error.code === 'EPERM';
    }
}

async function readLockOwner(lockPath) {
    const ownerPath = path.join(lockPath, 'owner.json');

    try {
        const raw = await fs.promises.readFile(ownerPath, 'utf8');
        const parsed = JSON.parse(raw);

        return parsed && typeof parsed === 'object'
            ? parsed
            : null;
    } catch (_error) {
        return null;
    }
}

async function removeLockDirectory(lockPath) {
    await fs.promises.rm(lockPath, { recursive: true, force: true });
}

async function removeDeadOwnerLockIfNeeded(lockPath) {
    const owner = await readLockOwner(lockPath);

    if (!owner) {
        return false;
    }

    if (isProcessAlive(owner.pid)) {
        return false;
    }

    await removeLockDirectory(lockPath);
    return true;
}

async function removeStaleLockIfNeeded(lockPath, staleMs) {
    if (!Number.isFinite(Number(staleMs)) || Number(staleMs) <= 0) {
        return false;
    }

    try {
        const stat = await fs.promises.stat(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;

        if (ageMs < staleMs) {
            return false;
        }

        await fs.promises.rm(lockPath, { recursive: true, force: true });
        return true;
    } catch (_error) {
        return false;
    }
}

async function tryCleanupAbandonedLock(lockPath, staleMs) {
    if (await removeDeadOwnerLockIfNeeded(lockPath)) {
        return {
            removed: true,
            reason: 'owner_dead_or_missing'
        };
    }

    if (await removeStaleLockIfNeeded(lockPath, staleMs)) {
        return {
            removed: true,
            reason: 'stale'
        };
    }

    return {
        removed: false,
        reason: ''
    };
}

async function acquireRepoLock(config, lockKey) {
    const lockPath = buildRepoLockPath(config, lockKey);
    const timeoutMs = Math.max(1000, Math.floor(config.reviewRuntime.repoLockTimeoutMs || 120000));
    const retryMs = Math.max(50, Math.floor(config.reviewRuntime.repoLockRetryMs || 300));
    const staleMs = Math.max(0, Math.floor(config.reviewRuntime.repoLockStaleMs || 1800000));
    const deadline = Date.now() + timeoutMs;

    await ensureDir(path.dirname(lockPath));

    while (Date.now() <= deadline) {
        try {
            await fs.promises.mkdir(lockPath);
            await fs.promises.writeFile(path.join(lockPath, 'owner.json'), JSON.stringify({
                pid: process.pid,
                lockKey,
                createdAt: new Date().toISOString()
            }, null, 2), 'utf8');

            return async () => {
                await fs.promises.rm(lockPath, { recursive: true, force: true });
            };
        } catch (error) {
            if (error.code !== 'EEXIST') {
                throw error;
            }

            await tryCleanupAbandonedLock(lockPath, staleMs);
            await sleep(retryMs);
        }
    }

    throw new Error(`仓库锁等待超时：${lockKey}`);
}

async function cleanupAbandonedRepoLocks(config) {
    const staleMs = Math.max(0, Math.floor(config.reviewRuntime.repoLockStaleMs || 1800000));
    const lockRoot = path.join(
        config.reviewRuntime.dataDir,
        config.reviewRuntime.lockDirName || 'locks'
    );
    const summary = {
        lockRoot,
        scanned: 0,
        removed: 0,
        kept: 0,
        errors: 0,
        details: []
    };

    let entries = [];

    try {
        entries = await fs.promises.readdir(lockRoot, { withFileTypes: true });
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return summary;
        }

        throw error;
    }

    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }

        const lockPath = path.join(lockRoot, entry.name);
        summary.scanned += 1;

        try {
            const cleanupResult = await tryCleanupAbandonedLock(lockPath, staleMs);

            if (cleanupResult.removed) {
                summary.removed += 1;
                summary.details.push({
                    lockPath,
                    action: 'removed',
                    reason: cleanupResult.reason
                });
            } else {
                summary.kept += 1;
            }
        } catch (error) {
            summary.errors += 1;
            summary.details.push({
                lockPath,
                action: 'error',
                message: error.message
            });
        }
    }

    return summary;
}

function withRepoLock(config, lockKey, task) {
    const previous = repoLocks.get(lockKey) || Promise.resolve();
    const tracked = previous
        .catch(() => {})
        .then(async () => {
            const release = await acquireRepoLock(config, lockKey);

            try {
                return await task();
            } finally {
                await release();
            }
        })
        .finally(() => {
            if (repoLocks.get(lockKey) === tracked) {
                repoLocks.delete(lockKey);
            }
        });

    repoLocks.set(lockKey, tracked);
    return tracked;
}

async function pathExists(targetPath) {
    try {
        await fs.promises.access(targetPath, fs.constants.F_OK);
        return true;
    } catch (_error) {
        return false;
    }
}

async function ensureRemote(repoDir, remoteName, remoteUrl) {
    try {
        const result = await runCommand('git', ['-C', repoDir, 'remote', 'get-url', remoteName]);
        const currentUrl = result.stdout.trim();

        if (currentUrl !== remoteUrl) {
            await runCommand('git', ['-C', repoDir, 'remote', 'set-url', remoteName, remoteUrl]);
        }
    } catch (_error) {
        await runCommand('git', ['-C', repoDir, 'remote', 'add', remoteName, remoteUrl]);
    }
}

async function ensureRepository(config, origin, projectInfo) {
    const repoDir = buildRepoCachePath(config, origin, projectInfo.path_with_namespace);
    const cloneUrl = pickCloneUrl(config, projectInfo);
    const exists = await pathExists(repoDir);

    await ensureDir(path.dirname(repoDir));

    if (!exists) {
        await runGit(config, ['clone', cloneUrl, repoDir], {
            remoteUrl: cloneUrl
        });
    }

    return repoDir;
}

function buildWorktreePath(config, origin, projectPath, mrInfo, jobId) {
 const url = new URL(origin)
 const normalizedProjectPath = typeof projectPath === 'string' ? projectPath : ''

 if (isWindowsPlatform()) {
 let mrIdValue = 'mr'
 let sourceBranchValue = ''

 if (mrInfo) {
 if (mrInfo.iid) {
 mrIdValue = mrInfo.iid
 } else if (mrInfo.id) {
 mrIdValue = mrInfo.id
 }

 if (typeof mrInfo.source_branch === 'string') {
 sourceBranchValue = mrInfo.source_branch
 }
 }

 const mrId = toSafePathSegment(mrIdValue)
 const branchSegment = toSafePathSegment(sourceBranchValue).slice(0, 24)
 const jobValue = typeof jobId === 'string' ? jobId : ''
 const jobSegment = buildCompactKey([jobValue, sourceBranchValue, mrId]).slice(0, 8)
 const worktreeSegment = ['mr', mrId, branchSegment, jobSegment].filter(Boolean).join('_')

 return path.join(
 config.reviewRuntime.dataDir,
 'worktrees',
 toSafePathSegment(url.host),
 buildCompactRepoSegment(origin, normalizedProjectPath),
 worktreeSegment
 )
 }

 let mrIdValue = ''
 let sourceBranchValue = ''

 if (mrInfo) {
 if (mrInfo.iid) {
 mrIdValue = mrInfo.iid
 } else if (mrInfo.id) {
 mrIdValue = mrInfo.id
 }

 if (typeof mrInfo.source_branch === 'string') {
 sourceBranchValue = mrInfo.source_branch
 }
 }

 const jobValue = typeof jobId === 'string' ? jobId : ''
 const mrParts = [
 'mr',
 toSafePathSegment(mrIdValue),
 toSafePathSegment(sourceBranchValue),
 toSafePathSegment(jobValue)
 ].filter(Boolean)
 const mrSegment = mrParts.length ? mrParts.join('_') : 'mr_' + Date.now()

 return path.join(
 config.reviewRuntime.dataDir,
 'worktrees',
 toSafePathSegment(url.host),
 ...normalizedProjectPath.split('/').map(toSafePathSegment),
 mrSegment
 )
}

async function ensureWorktree(config, repoDir, worktreeDir, ref) {
    await ensureDir(path.dirname(worktreeDir));

    const recreateWorktree = async () => {
        try {
            await runGit(config, ['-C', repoDir, 'worktree', 'remove', '--force', worktreeDir]);
        } catch (_error) {
            // ignore
        }

        await fs.promises.rm(worktreeDir, { recursive: true, force: true });
        await runGit(config, ['-C', repoDir, 'worktree', 'prune']);
        await runGit(config, ['-C', repoDir, 'worktree', 'add', '--detach', worktreeDir, ref]);
    };

    if (!await pathExists(worktreeDir)) {
        await recreateWorktree();
        return worktreeDir;
    }

    try {
        await runGit(config, ['-C', worktreeDir, 'rev-parse', '--is-inside-work-tree']);
    } catch (_error) {
        await recreateWorktree();
        return worktreeDir;
    }

    await runGit(config, ['-C', worktreeDir, 'reset', '--hard', ref]);
    await runGit(config, ['-C', worktreeDir, 'clean', '-fd']);
    return worktreeDir;
}

async function resolveCommitSha(repoDir, ref) {
    const result = await runCommand('git', ['-C', repoDir, 'rev-parse', `${ref}^{commit}`]);
    return result.stdout.trim();
}

async function resolveMergeBase(repoDir, leftCommit, rightCommit) {
    const result = await runCommand('git', ['-C', repoDir, 'merge-base', leftCommit, rightCommit]);
    return result.stdout.trim();
}

function buildDiffRange(repoSetup) {
    const leftCommit = repoSetup.baseSha || repoSetup.targetSha || repoSetup.targetRef;
    const rightCommit = repoSetup.sourceSha || repoSetup.sourceRef;
    return `${leftCommit}...${rightCommit}`;
}

function normalizeCommitSha(value) {
    return String(value || '').trim();
}

async function hasCommit(repoDir, commitSha) {
    const normalizedSha = normalizeCommitSha(commitSha);

    if (!normalizedSha) {
        return false;
    }

    try {
        await runCommand('git', ['-C', repoDir, 'cat-file', '-e', `${normalizedSha}^{commit}`]);
        return true;
    } catch (_error) {
        return false;
    }
}

async function tryFetchCommit(config, { repoDir, remoteName, remoteUrl, branchName, commitSha }) {
    if (!remoteName || !remoteUrl || !commitSha) {
        return false;
    }

    if (branchName) {
        try {
            await runGit(config, ['-C', repoDir, 'fetch', remoteName, branchName, '--prune'], {
                remoteUrl
            });
        } catch (_error) {
            // ignore
        }

        if (await hasCommit(repoDir, commitSha)) {
            return true;
        }
    }

    try {
        await runGit(config, ['-C', repoDir, 'fetch', remoteName, commitSha], {
            remoteUrl
        });
    } catch (_error) {
        // ignore
    }

    return hasCommit(repoDir, commitSha);
}

async function ensureFrozenCommitAvailable(config, { repoDir, commitSha, label, candidates = [] }) {
    const normalizedSha = normalizeCommitSha(commitSha);

    if (!normalizedSha) {
        return '';
    }

    if (await hasCommit(repoDir, normalizedSha)) {
        return normalizedSha;
    }

    for (const candidate of candidates) {
        const restored = await tryFetchCommit(config, {
            repoDir,
            remoteName: candidate.remoteName,
            remoteUrl: candidate.remoteUrl,
            branchName: candidate.branchName,
            commitSha: normalizedSha
        });

        if (restored) {
            return normalizedSha;
        }
    }

    throw new Error(`已冻结的 MR ${label} 提交 ${normalizedSha.slice(0, 12)} 无法在远端恢复，可能已发生 force-push 或分支重写，请重新发起 CR 获取新快照。`);
}

async function prepareMergeRequestRepository(config, mrInfo, targetProject, sourceProject, job) {
    const repoOrigin = mrInfo.web_url ? new URL(mrInfo.web_url).origin : sourceProject.web_url;
    const repoDir = buildRepoCachePath(config, repoOrigin, targetProject.path_with_namespace);

    return withRepoLock(config, repoDir, async () => {
        const snapshot = job && job.request ? job.request.mergeRequestSnapshot : null;
        const ensuredRepoDir = await ensureRepository(config, repoOrigin, targetProject);
        const targetCloneUrl = pickCloneUrl(config, targetProject);
        const sourceCloneUrl = sourceProject ? pickCloneUrl(config, sourceProject) : targetCloneUrl;
        const targetRef = `origin/${mrInfo.target_branch}`;
        const sourceRemoteName = sourceProject && sourceProject.id !== targetProject.id ? 'mr-source' : 'origin';
        const sourceRemoteUrl = sourceProject && sourceProject.id !== targetProject.id ? sourceCloneUrl : targetCloneUrl;

        await ensureRemote(ensuredRepoDir, 'origin', targetCloneUrl);

        if (sourceProject && sourceProject.id !== targetProject.id) {
            await ensureRemote(ensuredRepoDir, 'mr-source', sourceCloneUrl);
        }

        await runGit(config, ['-C', ensuredRepoDir, 'fetch', 'origin', mrInfo.target_branch, '--prune'], {
            remoteUrl: targetCloneUrl
        });

        if (sourceProject && sourceProject.id !== targetProject.id) {
            await runGit(config, ['-C', ensuredRepoDir, 'fetch', 'mr-source', mrInfo.source_branch, '--prune'], {
                remoteUrl: sourceCloneUrl
            });
        } else {
            await runGit(config, ['-C', ensuredRepoDir, 'fetch', 'origin', mrInfo.source_branch, '--prune'], {
                remoteUrl: targetCloneUrl
            });
        }

        const sourceRef = sourceProject && sourceProject.id !== targetProject.id
            ? `mr-source/${mrInfo.source_branch}`
            : `origin/${mrInfo.source_branch}`;
        const frozenSourceSha = snapshot
            ? await ensureFrozenCommitAvailable(config, {
                repoDir: ensuredRepoDir,
                commitSha: snapshot.sourceSha,
                label: '源',
                candidates: [
                    {
                        remoteName: sourceRemoteName,
                        remoteUrl: sourceRemoteUrl,
                        branchName: mrInfo.source_branch
                    }
                ]
            })
            : '';
        const frozenBaseSha = snapshot
            ? await ensureFrozenCommitAvailable(config, {
                repoDir: ensuredRepoDir,
                commitSha: snapshot.baseSha,
                label: '基线',
                candidates: [
                    {
                        remoteName: sourceRemoteName,
                        remoteUrl: sourceRemoteUrl,
                        branchName: mrInfo.source_branch
                    },
                    {
                        remoteName: 'origin',
                        remoteUrl: targetCloneUrl,
                        branchName: mrInfo.target_branch
                    }
                ]
            })
            : '';
        const targetSha = normalizeCommitSha(snapshot && snapshot.targetSha)
            || await resolveCommitSha(ensuredRepoDir, targetRef);
        const sourceSha = frozenSourceSha || await resolveCommitSha(ensuredRepoDir, sourceRef);
        const baseSha = frozenBaseSha || await resolveMergeBase(ensuredRepoDir, targetSha, sourceSha);
        const worktreeDir = await ensureWorktree(
            config,
            ensuredRepoDir,
            buildWorktreePath(config, repoOrigin, targetProject.path_with_namespace, mrInfo, job && job.id),
            sourceSha
        );
        const repoSetup = {
            repoDir: ensuredRepoDir,
            targetRef,
            sourceRef,
            targetSha,
            sourceSha,
            baseSha,
            worktreeDir
        };

        repoSetup.diffRange = buildDiffRange(repoSetup);

        console.log('[CR Runtime][Repo] 已冻结 MR 快照：', JSON.stringify({
            jobId: job && job.id ? job.id : '',
            snapshotCapturedAt: snapshot && snapshot.capturedAt ? snapshot.capturedAt : '',
            repoDir: repoSetup.repoDir,
            targetRef: repoSetup.targetRef,
            sourceRef: repoSetup.sourceRef,
            targetSha: repoSetup.targetSha,
            sourceSha: repoSetup.sourceSha,
            baseSha: repoSetup.baseSha,
            diffRange: repoSetup.diffRange,
            worktreeDir: repoSetup.worktreeDir
        }, null, 2));

        return repoSetup;
    });
}

async function cleanupRepositoryWorkspace(repoSetup, config = null) {
    if (!repoSetup || !repoSetup.repoDir || !repoSetup.worktreeDir) {
        return;
    }

    const lockKey = repoSetup.repoDir;
    const runWorkspaceGit = (args = []) => {
        if (config && config.reviewRuntime) {
            return runGit(config, args);
        }

        return runCommand('git', args);
    };
    const executeCleanup = async () => {
        try {
            await runWorkspaceGit(['-C', repoSetup.repoDir, 'worktree', 'remove', '--force', repoSetup.worktreeDir]);
        } catch (_error) {
            // ignore
        }

        await fs.promises.rm(repoSetup.worktreeDir, { recursive: true, force: true });

        try {
            await runWorkspaceGit(['-C', repoSetup.repoDir, 'worktree', 'prune']);
        } catch (_error) {
            // ignore
        }
    };

    if (config && config.reviewRuntime) {
        return withRepoLock(config, lockKey, executeCleanup);
    }

    return executeCleanup();
}

function resolveDiffLimits(config, requestOptions = {}) {
    const maxChangedFiles = Number.isFinite(Number(requestOptions.maxChangedFiles)) && Number(requestOptions.maxChangedFiles) > 0
        ? Math.floor(Number(requestOptions.maxChangedFiles))
        : config.reviewRuntime.maxChangedFiles;
    const maxDiffChars = Number.isFinite(Number(requestOptions.maxDiffChars)) && Number(requestOptions.maxDiffChars) > 0
        ? Math.floor(Number(requestOptions.maxDiffChars))
        : config.reviewRuntime.maxDiffChars;

    return {
        maxChangedFiles,
        maxDiffChars
    };
}

function normalizeDiffPath(filePath) {
    return String(filePath || '')
        .trim()
        .replace(/^["']|["']$/g, '')
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^a\//, '')
        .replace(/^b\//, '');
}

function parseNameStatusLine(line) {
    const parts = String(line || '').split('\t').filter(Boolean);

    if (!parts.length) {
        return null;
    }

    const status = parts[0];

    if ((status.startsWith('R') || status.startsWith('C')) && parts.length >= 3) {
        return {
            rawLine: line,
            status,
            oldPath: normalizeDiffPath(parts[1]),
            newPath: normalizeDiffPath(parts[2])
        };
    }

    return {
        rawLine: line,
        status,
        oldPath: normalizeDiffPath(parts[1] || ''),
        newPath: normalizeDiffPath(parts[1] || '')
    };
}

function parseNameStatusOutput(text) {
    return String(text || '')
        .split('\n')
        .filter(Boolean)
        .map(parseNameStatusLine)
        .filter(Boolean);
}

function normalizeMarkerPath(markerValue) {
    const normalized = normalizeDiffPath(String(markerValue || '').replace(/^---\s+|^\+\+\+\s+/, ''));
    return normalized === '/dev/null' ? '' : normalized;
}

function findNameStatusEntry(entries = [], oldPath = '', newPath = '') {
    return entries.find((entry) => {
        return (
            (newPath && entry.newPath === newPath)
            || (oldPath && entry.oldPath === oldPath)
            || (newPath && entry.oldPath === newPath)
            || (oldPath && entry.newPath === oldPath)
        );
    }) || null;
}

function finalizeDiffFile(currentFile) {
    if (!currentFile) {
        return null;
    }

    return {
        ...currentFile,
        oldPath: normalizeDiffPath(currentFile.oldPath || currentFile.newPath),
        newPath: normalizeDiffPath(currentFile.newPath || currentFile.oldPath),
        oldLines: Array.from(new Set(currentFile.oldLines)).sort((leftValue, rightValue) => leftValue - rightValue),
        newLines: Array.from(new Set(currentFile.newLines)).sort((leftValue, rightValue) => leftValue - rightValue)
    };
}

function parseUnifiedDiff(diffText = '', nameStatusEntries = []) {
    const lines = String(diffText || '').split('\n');
    const files = [];
    let currentFile = null;
    let oldLineNumber = 0;
    let newLineNumber = 0;
    let insideHunk = false;

    const flushCurrentFile = () => {
        const finalizedFile = finalizeDiffFile(currentFile);

        if (finalizedFile) {
            files.push(finalizedFile);
        }

        currentFile = null;
        insideHunk = false;
    };

    lines.forEach((line) => {
        if (line.startsWith('diff --git ')) {
            flushCurrentFile();
            const matched = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
            const oldPath = matched ? normalizeDiffPath(matched[1]) : '';
            const newPath = matched ? normalizeDiffPath(matched[2]) : '';
            const nameStatusEntry = findNameStatusEntry(nameStatusEntries, oldPath, newPath);

            currentFile = {
                status: nameStatusEntry ? nameStatusEntry.status : 'M',
                oldPath: nameStatusEntry ? nameStatusEntry.oldPath : oldPath,
                newPath: nameStatusEntry ? nameStatusEntry.newPath : newPath,
                oldLines: [],
                newLines: [],
                hunks: []
            };
            return;
        }

        if (!currentFile) {
            return;
        }

        if (line.startsWith('new file mode ')) {
            currentFile.status = 'A';
            return;
        }

        if (line.startsWith('deleted file mode ')) {
            currentFile.status = 'D';
            return;
        }

        if (line.startsWith('rename from ')) {
            currentFile.status = currentFile.status.startsWith('R') ? currentFile.status : 'R';
            currentFile.oldPath = normalizeDiffPath(line.slice('rename from '.length));
            return;
        }

        if (line.startsWith('rename to ')) {
            currentFile.status = currentFile.status.startsWith('R') ? currentFile.status : 'R';
            currentFile.newPath = normalizeDiffPath(line.slice('rename to '.length));
            return;
        }

        if (line.startsWith('--- ')) {
            const markerPath = normalizeMarkerPath(line.slice(4));

            if (markerPath) {
                currentFile.oldPath = markerPath;
            }
            return;
        }

        if (line.startsWith('+++ ')) {
            const markerPath = normalizeMarkerPath(line.slice(4));

            if (markerPath) {
                currentFile.newPath = markerPath;
            }
            return;
        }

        const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);

        if (hunkMatch) {
            oldLineNumber = Number(hunkMatch[1]);
            newLineNumber = Number(hunkMatch[3]);
            insideHunk = true;
            currentFile.hunks.push({
                oldStart: oldLineNumber,
                oldCount: Number(hunkMatch[2] || 1),
                newStart: newLineNumber,
                newCount: Number(hunkMatch[4] || 1)
            });
            return;
        }

        if (!insideHunk) {
            return;
        }

        if (line.startsWith('+') && !line.startsWith('+++')) {
            currentFile.newLines.push(newLineNumber);
            newLineNumber += 1;
            return;
        }

        if (line.startsWith('-') && !line.startsWith('---')) {
            currentFile.oldLines.push(oldLineNumber);
            oldLineNumber += 1;
            return;
        }

        if (line.startsWith(' ')) {
            oldLineNumber += 1;
            newLineNumber += 1;
            return;
        }

        if (line.startsWith('\\')) {
            return;
        }

        insideHunk = false;
    });

    flushCurrentFile();
    return files;
}

async function collectDiffArtifacts(config, repoSetup, requestOptions = {}) {
    const limits = resolveDiffLimits(config, requestOptions);
    const diffRange = buildDiffRange(repoSetup);
    const nameStatusResult = await runCommand('git', ['-C', repoSetup.repoDir, 'diff', '--name-status', diffRange]);
    const statResult = await runCommand('git', ['-C', repoSetup.repoDir, 'diff', '--stat', diffRange]);
    const diffResult = await runCommand('git', ['-C', repoSetup.repoDir, 'diff', '--unified=3', diffRange]);
    const nameStatusEntries = parseNameStatusOutput(nameStatusResult.stdout);
    const changedFiles = nameStatusEntries
        .slice(0, limits.maxChangedFiles)
        .map((entry) => entry.rawLine);
    const diffTruncated = diffResult.stdout.length > limits.maxDiffChars;
    const truncatedDiffText = diffTruncated
        ? `${diffResult.stdout.slice(0, limits.maxDiffChars)}\n\n[TRUNCATED_DIFF]`
        : diffResult.stdout;

    return {
        repoDir: repoSetup.repoDir,
        targetRef: repoSetup.targetRef,
        sourceRef: repoSetup.sourceRef,
        targetSha: repoSetup.targetSha,
        sourceSha: repoSetup.sourceSha,
        baseSha: repoSetup.baseSha,
        diffRange,
        changedFiles,
        changedPaths: nameStatusEntries.map((entry) => entry.newPath || entry.oldPath).filter(Boolean),
        stat: statResult.stdout.trim(),
        diffText: truncatedDiffText,
        diffTruncated,
        limits,
        fileDiffs: parseUnifiedDiff(diffResult.stdout, nameStatusEntries)
    };
}

module.exports = {
    cleanupAbandonedRepoLocks,
    cleanupRepositoryWorkspace,
    collectDiffArtifacts,
    prepareMergeRequestRepository
};
