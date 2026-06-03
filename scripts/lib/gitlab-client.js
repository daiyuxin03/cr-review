const {
    loadCrReviewSkillConfig
} = require('./runtime-config');
const { requestJson } = require('./utils/http-request');

function reloadGitlabRuntimeOptions(input) {
    const skillRoot = input && input.skill && typeof input.skill.rootDir === 'string'
        ? input.skill.rootDir.trim()
        : '';

    if (!skillRoot) {
        return null;
    }

    try {
        return loadCrReviewSkillConfig({
            skillRoot
        }).reviewRuntime;
    } catch (_error) {
        return null;
    }
}

function resolveGitlabRuntimeOptions(input) {
    const fallbackRuntimeOptions = reloadGitlabRuntimeOptions(input);

    if (input && input.reviewRuntime) {
        const inputGitlabToken = typeof input.reviewRuntime.gitlabToken === 'string'
            ? input.reviewRuntime.gitlabToken.trim()
            : '';
        const fallbackGitlabToken = fallbackRuntimeOptions && typeof fallbackRuntimeOptions.gitlabToken === 'string'
            ? fallbackRuntimeOptions.gitlabToken.trim()
            : '';
        const inputGitlabApiBasePath = typeof input.reviewRuntime.gitlabApiBasePath === 'string'
            && input.reviewRuntime.gitlabApiBasePath.trim()
            ? input.reviewRuntime.gitlabApiBasePath.trim()
            : '';

        return {
            gitlabToken: inputGitlabToken || fallbackGitlabToken,
            gitlabApiBasePath: inputGitlabApiBasePath
                || (fallbackRuntimeOptions && fallbackRuntimeOptions.gitlabApiBasePath)
                || '/api/v4'
        };
    }

    return {
        gitlabToken: input && typeof input.gitlabToken === 'string' && input.gitlabToken.trim()
            ? input.gitlabToken.trim()
            : (fallbackRuntimeOptions && typeof fallbackRuntimeOptions.gitlabToken === 'string'
                ? fallbackRuntimeOptions.gitlabToken.trim()
                : ''),
        gitlabApiBasePath: input && typeof input.gitlabApiBasePath === 'string' && input.gitlabApiBasePath.trim()
            ? input.gitlabApiBasePath.trim()
            : (fallbackRuntimeOptions && typeof fallbackRuntimeOptions.gitlabApiBasePath === 'string' && fallbackRuntimeOptions.gitlabApiBasePath.trim()
                ? fallbackRuntimeOptions.gitlabApiBasePath.trim()
                : '/api/v4')
    };
}

function buildApiUrl(origin, apiBasePath, pathname) {
    return `${origin.replace(/\/$/, '')}${apiBasePath}${pathname}`;
}

function getGitlabHeaders(input) {
    const runtimeOptions = resolveGitlabRuntimeOptions(input);

    if (!runtimeOptions.gitlabToken) {
        throw new Error('未配置 GITLAB_TOKEN，无法读取 GitLab MR 信息。');
    }

    return {
        'PRIVATE-TOKEN': runtimeOptions.gitlabToken
    };
}

async function requestGitlab(input, origin, pathname, options = {}) {
    const runtimeOptions = resolveGitlabRuntimeOptions(input);
    const url = buildApiUrl(origin, runtimeOptions.gitlabApiBasePath, pathname);
    const response = await requestJson({
        method: options.method || 'GET',
        url,
        headers: getGitlabHeaders(input),
        body: options.body,
        timeoutMs: options.timeoutMs || 30000
    });

    if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error(`GitLab API 请求失败：${response.statusCode} ${response.bodyText || ''}`);
    }

    return response.data;
}

async function getMergeRequest(input, mergeRequest, options = {}) {
    const encodedProjectPath = encodeURIComponent(mergeRequest.projectPath);
    return requestGitlab(
        input,
        mergeRequest.origin,
        `/projects/${encodedProjectPath}/merge_requests/${mergeRequest.iid}`,
        options
    );
}

async function getProjectById(input, origin, projectId, options = {}) {
    return requestGitlab(input, origin, `/projects/${encodeURIComponent(String(projectId))}`, options);
}

function buildMergeRequestSnapshot(mergeRequest, mrInfo) {
    const diffRefs = mrInfo && mrInfo.diff_refs ? mrInfo.diff_refs : {};
    const snapshot = {
        capturedAt: new Date().toISOString(),
        projectPath: mergeRequest.projectPath,
        iid: mergeRequest.iid,
        projectId: mrInfo.project_id || mrInfo.target_project_id || 0,
        targetProjectId: mrInfo.target_project_id || mrInfo.project_id || 0,
        sourceProjectId: mrInfo.source_project_id || mrInfo.target_project_id || mrInfo.project_id || 0,
        title: mrInfo.title || '',
        webUrl: mrInfo.web_url || mergeRequest.url,
        references: mrInfo.references || null,
        author: mrInfo.author
            ? {
                name: mrInfo.author.name || '',
                username: mrInfo.author.username || ''
            }
            : null,
        targetBranch: mrInfo.target_branch || '',
        sourceBranch: mrInfo.source_branch || '',
        targetSha: diffRefs.start_sha || '',
        sourceSha: diffRefs.head_sha || mrInfo.sha || '',
        baseSha: diffRefs.base_sha || ''
    };

    if (!snapshot.targetBranch || !snapshot.sourceBranch) {
        throw new Error('MR 分支信息缺失，无法冻结代码快照。');
    }

    if (!snapshot.sourceSha) {
        throw new Error('MR 源提交 SHA 缺失，无法冻结代码快照。');
    }

    if (!snapshot.baseSha) {
        throw new Error('MR 基线提交 SHA 缺失，无法冻结代码快照。');
    }

    return snapshot;
}

async function freezeMergeRequestSnapshot(input, mergeRequest, options = {}) {
    const mrInfo = await getMergeRequest(input, mergeRequest, {
        timeoutMs: options.timeoutMs || 5000
    });

    return buildMergeRequestSnapshot(mergeRequest, mrInfo);
}

async function createMergeRequestNote(input, mergeRequest, body, mrWebUrl = '') {
    const encodedProjectPath = encodeURIComponent(mergeRequest.projectPath);
    const note = await requestGitlab(
        input,
        mergeRequest.origin,
        `/projects/${encodedProjectPath}/merge_requests/${mergeRequest.iid}/notes`,
        {
            method: 'POST',
            body: {
                body
            },
            timeoutMs: 60000
        }
    );

    const noteId = note && (note.id || note.note_id);
    const url = note && note.web_url
        ? note.web_url
        : (mrWebUrl && noteId ? `${mrWebUrl}#note_${noteId}` : mrWebUrl || '');

    return {
        ...note,
        url
    };
}

async function createMergeRequestDiscussion(input, mergeRequest, body, position, mrWebUrl = '') {
    const encodedProjectPath = encodeURIComponent(mergeRequest.projectPath);
    const discussion = await requestGitlab(
        input,
        mergeRequest.origin,
        `/projects/${encodedProjectPath}/merge_requests/${mergeRequest.iid}/discussions`,
        {
            method: 'POST',
            body: {
                body,
                position
            },
            timeoutMs: 60000
        }
    );
    const firstNote = discussion && Array.isArray(discussion.notes) && discussion.notes.length
        ? discussion.notes[0]
        : null;
    const noteId = firstNote && (firstNote.id || firstNote.note_id);
    const url = firstNote && firstNote.web_url
        ? firstNote.web_url
        : (mrWebUrl && noteId ? `${mrWebUrl}#note_${noteId}` : mrWebUrl || '');

    return {
        ...discussion,
        url,
        noteId: noteId || 0
    };
}

module.exports = {
    buildApiUrl,
    buildMergeRequestSnapshot,
    createMergeRequestDiscussion,
    createMergeRequestNote,
    freezeMergeRequestSnapshot,
    getGitlabHeaders,
    getMergeRequest,
    getProjectById,
    requestGitlab,
    resolveGitlabRuntimeOptions
};
