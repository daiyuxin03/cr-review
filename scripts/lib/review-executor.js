const fs = require('fs');
const path = require('path');
const { collectDiffArtifacts } = require('./repo-cache');
const {
    normalizeSeverity,
    resolveKnowledgeContext
} = require('./knowledge-loader');
const { applyReviewPolicies } = require('./policy-engine');
const {
    CR_REVIEW_MODES,
    CR_REVIEW_ERROR_CODES,
    CR_REVIEW_STAGES,
    buildReviewError
} = require('./contracts');
const {
    buildInlineDiscussionMarkdown,
    buildMergeRequestNoteMarkdown,
    normalizeString
} = require('./renderers');
const {
    buildRecorderPaths,
    buildStageState,
    createExecutionRecorder
} = require('./execution-recorder');
const {
    validateReviewRequest
} = require('./request-validator');
const {
    readJson,
    writeJson
} = require('./utils/fs-json');
const {
    createMergeRequestDiscussion,
    createMergeRequestNote
} = require('./gitlab-client');
const {
    runCommand
} = require('./utils/run-command');

const OVERALL_RANK = {
    approve: 0,
    comment: 1,
    block: 2
};

function nowIsoString() {
    return new Date().toISOString();
}

async function appendJsonLine(filePath, payload) {
    await fs.promises.appendFile(filePath, `${JSON.stringify(payload)}\n`, 'utf8');
}

async function mergeRecord(filePath, patch) {
    const current = await readJson(filePath, {});
    const nextValue = {
        ...current,
        ...patch
    };

    await writeJson(filePath, nextValue);
    return nextValue;
}

async function setTaskStage(paths, stage, message = '', extra = {}) {
    const state = buildStageState(stage, message, extra);
    await writeJson(paths.statePath, state);
    await appendJsonLine(paths.eventsPath, {
        type: 'stage_changed',
        ...state
    });
    await mergeRecord(paths.recordPath, {
        lastStage: state.stage,
        lastStageLabel: state.label,
        updatedAt: state.updatedAt
    });
    return state;
}

async function addTaskEvent(paths, type, payload = {}) {
    const event = {
        type,
        createdAt: nowIsoString(),
        ...payload
    };
    await appendJsonLine(paths.eventsPath, event);
    return event;
}

function buildSnapshotSummary(snapshot = {}) {
    return {
        capturedAt: snapshot.capturedAt || '',
        sourceSha: snapshot.sourceSha || '',
        targetSha: snapshot.targetSha || '',
        baseSha: snapshot.baseSha || ''
    };
}

function resolveDurationMs(startedAt) {
    const timestamp = Date.parse(startedAt || '');

    if (!Number.isFinite(timestamp)) {
        return 0;
    }

    return Math.max(0, Date.now() - timestamp);
}

function normalizeLineNumber(value) {
    if (!Number.isFinite(Number(value)) || Number(value) <= 0) {
        return 0;
    }

    return Math.floor(Number(value));
}

function normalizePathText(value) {
    return String(value || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^a\//, '')
        .replace(/^b\//, '');
}

function raiseOverall(currentOverall, targetOverall) {
    const currentRank = OVERALL_RANK[currentOverall] ?? 0;
    const targetRank = OVERALL_RANK[targetOverall] ?? currentRank;
    return targetRank > currentRank ? targetOverall : currentOverall;
}

function mapOverallToShortText(overall) {
    if (overall === 'approve') {
        return '通过';
    }

    if (overall === 'block') {
        return '阻塞';
    }

    return '建议修改';
}

function mapSeverityToShortText(severity) {
    return normalizeSeverity(severity, 'P2');
}

function trimConclusionSummary(value, maxLength = 24) {
    return normalizeString(value)
        .replace(/[。；;，,\s]+$/g, '');
}

function buildFindingCountSummary(findings = []) {
    const counts = {
        P0: 0,
        P1: 0,
        P2: 0,
        P3: 0
    };

    findings.forEach((item) => {
        const severity = mapSeverityToShortText(item && item.severity);

        if (counts[severity] !== undefined) {
            counts[severity] += 1;
        }
    });

    return ['P0', 'P1', 'P2', 'P3']
        .filter((severity) => counts[severity] > 0)
        .map((severity) => `${severity}x${counts[severity]}`)
        .join('/');
}

function deriveOverallFromFindings(findings = []) {
    const severities = new Set(
        findings.map((item) => mapSeverityToShortText(item && item.severity)).filter(Boolean)
    );

    if (severities.has('P0') || severities.has('P1')) {
        return 'block';
    }

    if (findings.length) {
        return 'comment';
    }

    return 'approve';
}

function buildShortConclusion(reviewResult = {}) {
    const overallText = mapOverallToShortText(reviewResult.overall);
    const findingCountSummary = buildFindingCountSummary(reviewResult.findings);
    const summary = trimConclusionSummary(
        reviewResult.summary,
        findingCountSummary ? 22 : 28
    );
    const genericSummaries = new Set([
        '',
        '模型未返回摘要',
        '未发现明确阻塞问题'
    ]);
    let text = `CR 结论：${overallText}`;

    if (findingCountSummary) {
        text += `（${findingCountSummary}）`;
    }

    if (!genericSummaries.has(summary)) {
        text += `，${summary}`;
    } else if (!findingCountSummary && reviewResult.overall === 'approve') {
        text += '，未见阻塞项';
    }

    return `${text}。`;
}

function normalizeReviewResult(parsed, diffArtifacts, request) {
    const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
    const defaultScope = diffArtifacts.diffTruncated
        ? '基于本地冻结快照评审，但 diff 已截断，仅覆盖部分内容。'
        : '基于本地冻结快照评审，不受同仓库并发 fetch 影响。';
    const normalizedFindings = findings.map((item) => ({
        severity: normalizeSeverity(item.severity, 'P2'),
        title: item.title || '未命名问题',
        file: normalizePathText(item.file || ''),
        line: normalizeLineNumber(item.line),
        endLine: normalizeLineNumber(item.endLine),
        lineSide: item.lineSide === 'old'
            ? 'old'
            : (item.lineSide === 'new' ? 'new' : 'none'),
        reason: item.reason || '',
        suggestion: item.suggestion || ''
    }));
    const derivedOverall = deriveOverallFromFindings(normalizedFindings);
    const parsedOverall = ['approve', 'comment', 'block'].includes(parsed.overall)
        ? parsed.overall
        : '';

    return {
        reviewMode: parsed.reviewMode || (request.flags && request.flags.mode) || CR_REVIEW_MODES.MR_IMPACT,
        summary: parsed.summary || '模型未返回摘要。',
        overall: parsedOverall
            ? raiseOverall(parsedOverall, derivedOverall)
            : derivedOverall,
        risk: parsed.risk || '',
        scope: parsed.scope || defaultScope,
        repositoryInsights: Array.isArray(parsed.repositoryInsights) ? parsed.repositoryInsights : [],
        evidence: Array.isArray(parsed.evidence) ? parsed.evidence : [],
        findings: normalizedFindings,
        nextAction: parsed.nextAction || ''
    };
}

function containsChineseText(value) {
    return /[\u4E00-\u9FFF]/.test(String(value || ''));
}

function containsAsciiLetters(value) {
    return /[A-Za-z]/.test(String(value || ''));
}

function looksLikeTechnicalLiteral(value) {
    const normalized = normalizeString(value);

    if (!normalized) {
        return true;
    }

    if (/^https?:\/\//i.test(normalized)) {
        return true;
    }

    if (/^[A-Za-z0-9._\-/:\\]+$/.test(normalized)) {
        return true;
    }

    return false;
}

function requiresChineseNarrative(value) {
    const normalized = normalizeString(value);

    if (!normalized) {
        return false;
    }

    if (containsChineseText(normalized)) {
        return false;
    }

    if (!containsAsciiLetters(normalized)) {
        return false;
    }

    return !looksLikeTechnicalLiteral(normalized);
}

function validateReviewResultLanguage(reviewResult) {
    const violations = [];
    const findings = Array.isArray(reviewResult.findings) ? reviewResult.findings : [];
    const repositoryInsights = Array.isArray(reviewResult.repositoryInsights) ? reviewResult.repositoryInsights : [];

    const narrativeFields = [
        { field: 'summary', value: reviewResult.summary },
        { field: 'risk', value: reviewResult.risk },
        { field: 'scope', value: reviewResult.scope },
        { field: 'nextAction', value: reviewResult.nextAction }
    ];

    narrativeFields.forEach((item) => {
        if (requiresChineseNarrative(item.value)) {
            violations.push(item.field);
        }
    });

    findings.forEach((item, index) => {
        if (requiresChineseNarrative(item.title)) {
            violations.push(`findings[${index}].title`);
        }

        if (requiresChineseNarrative(item.reason)) {
            violations.push(`findings[${index}].reason`);
        }

        if (requiresChineseNarrative(item.suggestion)) {
            violations.push(`findings[${index}].suggestion`);
        }
    });

    repositoryInsights.forEach((item, index) => {
        if (requiresChineseNarrative(item)) {
            violations.push(`repositoryInsights[${index}]`);
        }
    });

    return violations;
}

function buildMrInfoFromSnapshot(request) {
    const snapshot = request && request.mergeRequestSnapshot ? request.mergeRequestSnapshot : null;

    if (!snapshot) {
        return null;
    }

    return {
        iid: snapshot.iid || '',
        title: snapshot.title || '',
        web_url: snapshot.webUrl || (request.mergeRequest ? request.mergeRequest.url : ''),
        source_branch: snapshot.sourceBranch || '',
        target_branch: snapshot.targetBranch || '',
        author: snapshot.author || null,
        references: snapshot.references || null,
        project_id: snapshot.projectId || snapshot.targetProjectId || 0,
        target_project_id: snapshot.targetProjectId || snapshot.projectId || 0,
        source_project_id: snapshot.sourceProjectId || snapshot.targetProjectId || snapshot.projectId || 0,
        diff_refs: {
            base_sha: snapshot.baseSha || '',
            head_sha: snapshot.sourceSha || '',
            start_sha: snapshot.targetSha || ''
        },
        sha: snapshot.sourceSha || ''
    };
}

function mapStageToErrorCode(stage) {
    switch (stage) {
    case CR_REVIEW_STAGES.VALIDATING_INPUT:
        return CR_REVIEW_ERROR_CODES.INVALID_REQUEST;
    case CR_REVIEW_STAGES.LOADING_MR:
    case CR_REVIEW_STAGES.FREEZING_SNAPSHOT:
        return CR_REVIEW_ERROR_CODES.SNAPSHOT_FAILED;
    case CR_REVIEW_STAGES.PREPARING_REPO:
    case CR_REVIEW_STAGES.PREPARED:
        return CR_REVIEW_ERROR_CODES.REPO_PREPARE_FAILED;
    case CR_REVIEW_STAGES.COLLECTING_DIFF:
        return CR_REVIEW_ERROR_CODES.DIFF_COLLECTION_FAILED;
    case CR_REVIEW_STAGES.LOADING_KNOWLEDGE:
        return CR_REVIEW_ERROR_CODES.KNOWLEDGE_LOAD_FAILED;
    case CR_REVIEW_STAGES.REVIEWING:
        return CR_REVIEW_ERROR_CODES.MODEL_FAILED;
    case CR_REVIEW_STAGES.PUBLISHING_GITLAB_NOTE:
        return CR_REVIEW_ERROR_CODES.GITLAB_REQUEST_FAILED;
    case CR_REVIEW_STAGES.RENDERING_REPORT:
        return CR_REVIEW_ERROR_CODES.REPORT_RENDER_FAILED;
    default:
        return CR_REVIEW_ERROR_CODES.UNKNOWN_ERROR;
    }
}

function resolveReviewErrorCode(error, stage) {
    const availableCodes = new Set(Object.values(CR_REVIEW_ERROR_CODES));

    if (error && availableCodes.has(error.reviewCode)) {
        return error.reviewCode;
    }

    if (error && availableCodes.has(error.code)) {
        return error.code;
    }

    return mapStageToErrorCode(stage);
}

function normalizePublishOptions(config, request = {}) {
    const publish = request.publish && typeof request.publish === 'object'
        ? request.publish
        : {};

    return {
        gitlabComment: typeof publish.gitlabComment === 'boolean'
            ? publish.gitlabComment
            : Boolean(config.reviewRuntime.defaultPublishGitlabComment),
        summaryNote: typeof publish.summaryNote === 'boolean'
            ? publish.summaryNote
            : Boolean(config.reviewRuntime.publishSummaryNote),
        inlineComments: typeof publish.inlineComments === 'boolean'
            ? publish.inlineComments
            : Boolean(config.reviewRuntime.publishInlineComments),
        toolName: typeof publish.toolName === 'string' && publish.toolName.trim()
            ? publish.toolName.trim()
            : 'cr-review'
    };
}

function hasGitlabPublishCapability(config) {
    return Boolean(
        config
        && config.reviewRuntime
        && typeof config.reviewRuntime.gitlabToken === 'string'
        && config.reviewRuntime.gitlabToken.trim()
    );
}

function hasMergeRequestPublishTarget(request = {}) {
    const mergeRequest = request && request.mergeRequest && typeof request.mergeRequest === 'object'
        ? request.mergeRequest
        : {};

    return Boolean(
        typeof mergeRequest.origin === 'string' && mergeRequest.origin.trim()
        && typeof mergeRequest.projectPath === 'string' && mergeRequest.projectPath.trim()
        && typeof mergeRequest.iid === 'string' && mergeRequest.iid.trim()
    );
}

function resolvePublishSkipReason(config, request) {
    if (!hasGitlabPublishCapability(config)) {
        return 'missing_gitlab_token';
    }

    if (!hasMergeRequestPublishTarget(request)) {
        return 'missing_merge_request_target';
    }

    return '';
}

function buildFailureResult(request, stage, error) {
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    const code = resolveReviewErrorCode(error, stage);
    const context = error && error.context && typeof error.context === 'object'
        ? { ...error.context }
        : {};

    if (error && error.codexArtifactDir) {
        context.codexArtifactDir = error.codexArtifactDir;
    }

    const details = {
        stage,
        context: Object.keys(context).length ? context : undefined,
        retriable: typeof (error && error.retriable) === 'boolean'
            ? error.retriable
            : [
                CR_REVIEW_ERROR_CODES.NETWORK_UNAVAILABLE,
                CR_REVIEW_ERROR_CODES.SNAPSHOT_FAILED,
                CR_REVIEW_ERROR_CODES.GITLAB_REQUEST_FAILED,
                CR_REVIEW_ERROR_CODES.REPO_PREPARE_FAILED,
                CR_REVIEW_ERROR_CODES.DIFF_COLLECTION_FAILED,
                CR_REVIEW_ERROR_CODES.KNOWLEDGE_LOAD_FAILED,
                CR_REVIEW_ERROR_CODES.MODEL_FAILED
            ].includes(code)
    };

    if (error && error.field) {
        details.field = error.field;
    }

    if (error && error.hint) {
        details.hint = error.hint;
    }

    return {
        ok: false,
        requestId: request.requestId || '',
        stage: stage || CR_REVIEW_STAGES.FAILED,
        error: buildReviewError(code, message, details)
    };
}

function summarizeRepoSetup(repoSetup) {
    if (!repoSetup) {
        return {};
    }

    return {
        repoDir: repoSetup.repoDir || '',
        worktreeDir: repoSetup.worktreeDir || '',
        targetRef: repoSetup.targetRef || '',
        sourceRef: repoSetup.sourceRef || '',
        targetSha: repoSetup.targetSha || '',
        sourceSha: repoSetup.sourceSha || '',
        baseSha: repoSetup.baseSha || '',
        diffRange: repoSetup.diffRange || ''
    };
}

function summarizeDiffArtifacts(diffArtifacts) {
    if (!diffArtifacts) {
        return {};
    }

    return {
        diffRange: diffArtifacts.diffRange || '',
        changedFiles: Array.isArray(diffArtifacts.changedFiles) ? diffArtifacts.changedFiles : [],
        changedPaths: Array.isArray(diffArtifacts.changedPaths) ? diffArtifacts.changedPaths : [],
        stat: diffArtifacts.stat || '',
        diffTruncated: Boolean(diffArtifacts.diffTruncated),
        fileDiffCount: Array.isArray(diffArtifacts.fileDiffs) ? diffArtifacts.fileDiffs.length : 0,
        limits: diffArtifacts.limits || {}
    };
}

function summarizeKnowledgeContext(knowledgeContext) {
    if (!knowledgeContext) {
        return {};
    }

    return {
        output: knowledgeContext.output || {},
        roots: Array.isArray(knowledgeContext.roots) ? knowledgeContext.roots : [],
        sourceCount: Array.isArray(knowledgeContext.sources) ? knowledgeContext.sources.length : 0,
        selectedSourceIds: Array.isArray(knowledgeContext.sources)
            ? knowledgeContext.sources.map((item) => item.id || item.title || '').filter(Boolean)
            : [],
        policies: knowledgeContext.policies || {}
    };
}

async function resolveGitRoot(startDir) {
    const result = await runCommand('git', ['rev-parse', '--show-toplevel'], {
        cwd: startDir
    });

    return result.stdout.trim();
}

async function resolveCommitSha(repoDir, ref) {
    const result = await runCommand('git', ['rev-parse', `${ref}^{commit}`], {
        cwd: repoDir
    });

    return result.stdout.trim();
}

async function resolveMergeBase(repoDir, leftRef, rightRef) {
    const result = await runCommand('git', ['merge-base', leftRef, rightRef], {
        cwd: repoDir
    });

    return result.stdout.trim();
}

function buildLocalSnapshot(request, repoSetup) {
    const existingSnapshot = request.mergeRequestSnapshot || {};
    const mergeRequest = request.mergeRequest || {};

    return {
        capturedAt: existingSnapshot.capturedAt || nowIsoString(),
        projectPath: existingSnapshot.projectPath || mergeRequest.projectPath || '',
        iid: existingSnapshot.iid || mergeRequest.iid || '',
        projectId: existingSnapshot.projectId || 0,
        targetProjectId: existingSnapshot.targetProjectId || 0,
        sourceProjectId: existingSnapshot.sourceProjectId || 0,
        title: existingSnapshot.title || '',
        webUrl: existingSnapshot.webUrl || mergeRequest.url || '',
        references: existingSnapshot.references || null,
        author: existingSnapshot.author || null,
        targetBranch: existingSnapshot.targetBranch || repoSetup.targetRef || '',
        sourceBranch: existingSnapshot.sourceBranch || repoSetup.sourceRef || '',
        targetSha: existingSnapshot.targetSha || repoSetup.targetSha || '',
        sourceSha: existingSnapshot.sourceSha || repoSetup.sourceSha || '',
        baseSha: existingSnapshot.baseSha || repoSetup.baseSha || ''
    };
}

async function prepareLocalRepositoryContext(config, request, hooks = {}) {
    const workspace = request.workspace || {};
    const reportProgress = async (stage, message) => {
        if (typeof hooks.onProgress === 'function') {
            await hooks.onProgress({
                stage,
                message
            });
        }
    };

    await reportProgress(CR_REVIEW_STAGES.PREPARING_REPO, '正在准备当前本地仓库上下文。');

    const startDir = path.resolve(workspace.repoDir || process.cwd());
    const repoDir = await resolveGitRoot(startDir);
    const worktreeDir = path.resolve(workspace.worktreeDir || repoDir);
    const sourceRef = workspace.sourceRef || 'HEAD';
    const sourceSha = workspace.sourceSha || await resolveCommitSha(repoDir, sourceRef);
    const targetRef = workspace.targetRef || workspace.baseRef || 'HEAD~1';
    const targetSha = workspace.targetSha || await resolveCommitSha(repoDir, targetRef).catch(() => sourceSha);
    const baseSha = workspace.baseSha || await resolveMergeBase(repoDir, targetSha, sourceSha).catch(() => targetSha);
    const repoSetup = {
        repoDir,
        worktreeDir,
        targetRef,
        sourceRef,
        targetSha,
        sourceSha,
        baseSha,
        diffRange: `${baseSha || targetSha}...${sourceSha}`,
        shouldCleanupWorktree: Boolean(workspace.shouldCleanupWorktree)
    };

    await reportProgress(CR_REVIEW_STAGES.COLLECTING_DIFF, '正在采集当前仓库的 diff 与上下文。');
    const diffArtifacts = await collectDiffArtifacts(config, repoSetup, request.options);
    await reportProgress(CR_REVIEW_STAGES.LOADING_KNOWLEDGE, '正在加载当前仓库的规则与知识库。');

    const snapshot = buildLocalSnapshot(request, repoSetup);
    const mrInfo = buildMrInfoFromSnapshot({
        mergeRequestSnapshot: snapshot,
        mergeRequest: request.mergeRequest || {}
    }) || {
        web_url: request.mergeRequest && request.mergeRequest.url ? request.mergeRequest.url : ''
    };
    const publish = normalizePublishOptions(config, request);
    const knowledgeContext = resolveKnowledgeContext(config, {
        request,
        mrInfo,
        repoSetup,
        diffArtifacts
    });

    return {
        snapshot,
        mrInfo,
        publish,
        repoSetup,
        diffArtifacts,
        knowledgeContext
    };
}

function findMatchingFileDiff(diffArtifacts, filePath) {
    const normalizedPath = normalizePathText(filePath);
    const fileDiffs = Array.isArray(diffArtifacts.fileDiffs) ? diffArtifacts.fileDiffs : [];

    if (!normalizedPath) {
        return null;
    }

    const exactMatch = fileDiffs.find((item) => item.newPath === normalizedPath || item.oldPath === normalizedPath);

    if (exactMatch) {
        return exactMatch;
    }

    const suffixMatches = fileDiffs.filter((item) => {
        return (
            item.newPath === normalizedPath
            || item.oldPath === normalizedPath
            || item.newPath.endsWith(`/${normalizedPath}`)
            || item.oldPath.endsWith(`/${normalizedPath}`)
        );
    });

    return suffixMatches.length === 1 ? suffixMatches[0] : null;
}

function resolveInlinePosition(diffArtifacts, snapshot, finding) {
    const lineNumber = normalizeLineNumber(finding.line);

    if (!finding.file || !lineNumber) {
        return null;
    }

    const fileDiff = findMatchingFileDiff(diffArtifacts, finding.file);

    if (!fileDiff) {
        return null;
    }

    const side = finding.lineSide === 'old' ? 'old' : 'new';
    const basePosition = {
        base_sha: snapshot.baseSha || '',
        head_sha: snapshot.sourceSha || '',
        start_sha: snapshot.targetSha || '',
        position_type: 'text',
        old_path: fileDiff.oldPath || fileDiff.newPath || normalizePathText(finding.file),
        new_path: fileDiff.newPath || fileDiff.oldPath || normalizePathText(finding.file)
    };

    if (side === 'old') {
        if (!Array.isArray(fileDiff.oldLines) || !fileDiff.oldLines.includes(lineNumber)) {
            return null;
        }

        return {
            ...basePosition,
            old_line: lineNumber
        };
    }

    if (!Array.isArray(fileDiff.newLines) || !fileDiff.newLines.includes(lineNumber)) {
        return null;
    }

    return {
        ...basePosition,
        new_line: lineNumber
    };
}

function planInlineComments(config, diffArtifacts, snapshot, findings = []) {
    const maxInlineCommentCount = Math.max(0, Math.floor(config.reviewRuntime.maxInlineCommentCount || 0));
    const commentable = [];
    const fallbackFindings = [];
    const skippedFindings = [];

    findings.forEach((finding) => {
        const position = resolveInlinePosition(diffArtifacts, snapshot, finding);

        if (!position) {
            fallbackFindings.push(finding);
            skippedFindings.push({
                finding,
                reason: 'missing_diff_anchor'
            });
            return;
        }

        if (commentable.length >= maxInlineCommentCount) {
            fallbackFindings.push(finding);
            skippedFindings.push({
                finding,
                reason: 'inline_comment_limit'
            });
            return;
        }

        commentable.push({
            finding,
            position
        });
    });

    return {
        commentable,
        fallbackFindings,
        skippedFindings
    };
}

function buildGitlabNoteInfo(noteInfo, mrUrl) {
    return {
        published: Boolean(noteInfo && noteInfo.published),
        id: noteInfo && (noteInfo.id || noteInfo.note_id) ? (noteInfo.id || noteInfo.note_id) : 0,
        url: noteInfo && noteInfo.url ? noteInfo.url : mrUrl,
        mrUrl
    };
}

async function publishGitlabComments(config, request, snapshot, mrInfo, diffArtifacts, reviewResult, knowledgeContext, policyResult, publish) {
    const mrUrl = mrInfo.web_url || request.mergeRequest.url;
    const inlinePlan = publish.inlineComments
        ? planInlineComments(config, diffArtifacts || {}, snapshot, reviewResult.findings)
        : {
            commentable: [],
            fallbackFindings: Array.isArray(reviewResult.findings) ? reviewResult.findings.slice() : [],
            skippedFindings: []
        };
    const inlineDiscussions = [];
    const skippedFindings = inlinePlan.skippedFindings.slice();
    const fallbackFindings = inlinePlan.fallbackFindings.slice();

    for (const item of inlinePlan.commentable) {
        try {
            const discussion = await createMergeRequestDiscussion(
                config,
                request.mergeRequest,
                buildInlineDiscussionMarkdown({
                    finding: item.finding,
                    taskId: request.taskId || request.requestId || '',
                    toolName: publish.toolName
                }),
                item.position,
                mrUrl
            );

            inlineDiscussions.push({
                finding: {
                    title: item.finding.title,
                    severity: item.finding.severity,
                    file: item.finding.file,
                    line: item.finding.line,
                    lineSide: item.finding.lineSide
                },
                url: discussion.url || mrUrl,
                noteId: discussion.noteId || 0,
                discussionId: discussion.id || ''
            });
        } catch (error) {
            skippedFindings.push({
                finding: item.finding,
                reason: `inline_publish_failed:${error.message}`
            });
            fallbackFindings.push(item.finding);
        }
    }

    const inlineComments = {
        publishedCount: inlineDiscussions.length,
        skippedCount: skippedFindings.length,
        fallbackFindings,
        skippedFindings
    };
    const mrNoteMarkdown = buildMergeRequestNoteMarkdown({
        request: {
            mergeRequest: request.mergeRequest,
            mentions: request.mentions || [],
            flags: request.flags || {}
        },
        mrInfo,
        reviewResult,
        taskId: request.taskId || request.requestId || '',
        toolName: publish.toolName,
        knowledge: knowledgeContext.output,
        policy: policyResult.policy,
        output: knowledgeContext && knowledgeContext.policies ? knowledgeContext.policies.output : {},
        inlineComments
    });
    let summaryNote = {
        published: false,
        id: 0,
        url: mrUrl,
        mrUrl
    };

    if (publish.summaryNote) {
        const noteInfo = await createMergeRequestNote(
            config,
            request.mergeRequest,
            mrNoteMarkdown,
            mrUrl
        );
        summaryNote = buildGitlabNoteInfo({
            published: true,
            id: noteInfo.id || noteInfo.note_id || 0,
            url: noteInfo.url || mrUrl
        }, mrUrl);
    }

    return {
        mrNoteMarkdown,
        summaryNote,
        inlineComments,
        inlineDiscussions
    };
}

async function prepareCrReviewContext(config, request, hooks = {}) {
    if (request.preparedContext && typeof request.preparedContext === 'object') {
        const preparedContext = request.preparedContext;
        const snapshot = preparedContext.snapshot || request.mergeRequestSnapshot || null;
        const mrInfo = preparedContext.mrInfo || buildMrInfoFromSnapshot({
            mergeRequestSnapshot: snapshot,
            mergeRequest: request.mergeRequest || {}
        }) || {};
        const publish = {
            ...normalizePublishOptions(config, request),
            ...(preparedContext.publish || {})
        };
        const repoSetup = preparedContext.repoSetup || null;
        const diffArtifacts = preparedContext.diffArtifacts || {};
        const knowledgeContext = resolveKnowledgeContext(config, {
            request,
            mrInfo,
            repoSetup,
            diffArtifacts
        });

        return {
            snapshot,
            mrInfo,
            publish,
            repoSetup,
            diffArtifacts,
            knowledgeContext
        };
    }

    return prepareLocalRepositoryContext(config, request, hooks);
}

function buildPreparedContextPayload(request, preparedContext, paths) {
    return {
        request: {
            ...request,
            mergeRequestSnapshot: preparedContext.snapshot,
            publish: preparedContext.publish
        },
        snapshot: preparedContext.snapshot,
        mrInfo: preparedContext.mrInfo,
        publish: preparedContext.publish,
        repoSetup: preparedContext.repoSetup,
        diffArtifacts: preparedContext.diffArtifacts,
        knowledgeContext: preparedContext.knowledgeContext,
        records: paths,
        preparedAt: nowIsoString()
    };
}

async function resolvePreparedTask(config, selector) {
    const normalizedSelector = String(selector || '').trim();

    if (!normalizedSelector) {
        throw new Error('缺少任务 ID 或 context.json 路径。');
    }

    let contextPath = '';

    if (normalizedSelector.endsWith('.json') || normalizedSelector.includes(path.sep)) {
        contextPath = path.resolve(normalizedSelector);
    } else {
        contextPath = buildRecorderPaths(config, normalizedSelector).contextPath;
    }

    const context = await readJson(contextPath, null);

    if (!context) {
        throw new Error(`未找到已准备的 skill 上下文：${normalizedSelector}`);
    }

    const requestId = context.request && context.request.requestId
        ? context.request.requestId
        : path.basename(path.dirname(contextPath));
    const paths = buildRecorderPaths(config, requestId);

    return {
        requestId,
        paths,
        context
    };
}

function extractReviewPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        return {};
    }

    if (input.reviewResult && typeof input.reviewResult === 'object' && !Array.isArray(input.reviewResult)) {
        return input.reviewResult;
    }

    if (input.parsed && typeof input.parsed === 'object' && !Array.isArray(input.parsed)) {
        return input.parsed;
    }

    return input;
}

function normalizeFailurePayload(requestId, stage, payload) {
    if (payload && payload.error && typeof payload.error === 'object') {
        const errorPayload = payload.error;
        return buildReviewError(
            errorPayload.code || mapStageToErrorCode(stage),
            errorPayload.message || '任务失败。',
            {
                stage: errorPayload.stage || stage,
                retriable: typeof errorPayload.retriable === 'boolean' ? errorPayload.retriable : undefined,
                context: errorPayload.context || undefined
            }
        );
    }

    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        return buildReviewError(
            payload.code || mapStageToErrorCode(stage),
            payload.message || '任务失败。',
            {
                stage: payload.stage || stage,
                retriable: typeof payload.retriable === 'boolean' ? payload.retriable : undefined,
                context: payload.context || undefined
            }
        );
    }

    return buildReviewError(
        mapStageToErrorCode(stage),
        String(payload || `任务 ${requestId} 失败。`),
        {
            stage
        }
    );
}

async function prepareCrReviewTask(config, requestInput, hooks = {}) {
    const validationResult = validateReviewRequest(requestInput);
    const normalizedRequest = validationResult.ok
        ? {
            ...validationResult.value,
            requestId: validationResult.value.requestId || requestInput.requestId || '',
            taskId: validationResult.value.taskId || requestInput.taskId || validationResult.value.requestId || '',
            rawText: validationResult.value.rawText || requestInput.rawText || ''
        }
        : {
            requestId: typeof requestInput.requestId === 'string' ? requestInput.requestId.trim() : '',
            taskId: typeof requestInput.taskId === 'string' ? requestInput.taskId.trim() : '',
            adapter: requestInput.adapter || {},
            mergeRequest: requestInput.mergeRequest || {},
            mentions: Array.isArray(requestInput.mentions) ? requestInput.mentions : [],
            workspace: requestInput.workspace || undefined,
            preparedContext: requestInput.preparedContext || undefined,
            flags: requestInput.flags || {},
            options: requestInput.options || {},
            publish: requestInput.publish || {},
            rawText: typeof requestInput.rawText === 'string' ? requestInput.rawText : ''
        };
    const recorder = await createExecutionRecorder(config, normalizedRequest);
    const request = {
        ...normalizedRequest,
        requestId: recorder.requestId,
        taskId: normalizedRequest.taskId || recorder.requestId
    };
    const reportProgress = async (stage, message, extra = {}) => {
        await recorder.setStage(stage, message, extra);

        if (typeof hooks.onProgress === 'function') {
            await hooks.onProgress({
                stage,
                message,
                ...extra
            });
        }
    };
    let currentStage = CR_REVIEW_STAGES.VALIDATING_INPUT;
    let repoSetup = null;
    await recorder.updateRecord({
        requestId: request.requestId,
        taskId: request.taskId || '',
        status: 'running'
    });

    if (!validationResult.ok) {
        const error = validationResult.errors[0] || buildReviewError(
            CR_REVIEW_ERROR_CODES.INVALID_REQUEST,
            '请求校验失败。'
        );
        const failureResult = {
            ok: false,
            requestId: request.requestId,
            stage: currentStage,
            error,
            validationErrors: validationResult.errors,
            records: recorder.paths
        };

        await recorder.updateRecord({
            status: 'failed',
            validationErrors: validationResult.errors
        });
        await recorder.saveError({
            ...error,
            validationErrors: validationResult.errors
        });
        await recorder.setStage(CR_REVIEW_STAGES.FAILED, `输入校验失败：${error.message}`, {
            failedStage: currentStage
        });
        return failureResult;
    }

    await reportProgress(currentStage, '输入校验通过，准备构建 CR skill 上下文。');

    try {
        const preparedContext = await prepareCrReviewContext(config, request, {
            onProgress: async (progress) => {
                currentStage = progress.stage || currentStage;
                await reportProgress(progress.stage, progress.message);
            }
        });
        const {
            snapshot,
            mrInfo,
            publish,
            diffArtifacts,
            knowledgeContext
        } = preparedContext;

        repoSetup = preparedContext.repoSetup;
        request.mergeRequestSnapshot = snapshot;
        const contextPayload = buildPreparedContextPayload(request, preparedContext, recorder.paths);

        await writeJson(recorder.paths.contextPath, contextPayload);
        await recorder.updateRecord({
            status: 'prepared',
            snapshot,
            mrInfo,
            repoSetup: summarizeRepoSetup(repoSetup),
            diffArtifacts: summarizeDiffArtifacts(diffArtifacts),
            knowledge: summarizeKnowledgeContext(knowledgeContext),
            publish,
            preparedAt: nowIsoString()
        });
        await recorder.addEvent('context_prepared', {
            changedFiles: Array.isArray(diffArtifacts.changedFiles) ? diffArtifacts.changedFiles.length : 0,
            diffRange: diffArtifacts.diffRange || '',
            worktreeDir: repoSetup && repoSetup.worktreeDir ? repoSetup.worktreeDir : ''
        });

        currentStage = CR_REVIEW_STAGES.PREPARED;
        await reportProgress(currentStage, '上下文已准备完成，等待审计代理执行。', {
            contextPath: recorder.paths.contextPath
        });

        return {
            ok: true,
            requestId: request.requestId || '',
            taskId: request.taskId || '',
            stage: CR_REVIEW_STAGES.PREPARED,
            contextPath: recorder.paths.contextPath,
            snapshot: buildSnapshotSummary(snapshot),
            mrInfo,
            repoSetup,
            diffArtifacts: summarizeDiffArtifacts(diffArtifacts),
            knowledge: knowledgeContext.output,
            publish,
            records: recorder.paths
        };
    } catch (error) {
        const failureResult = buildFailureResult(request, currentStage, error);
        failureResult.records = recorder.paths;
        await recorder.updateRecord({
            status: 'failed',
            failedStage: currentStage
        });
        await recorder.saveError(failureResult.error);
        await recorder.setStage(CR_REVIEW_STAGES.FAILED, `任务失败：${failureResult.error.message}`, {
            failedStage: currentStage
        });

        return failureResult;
    }
}

async function startCrReviewTask(config, selector, message = '审计代理已接管任务，正在执行代码评审。') {
    const { requestId, paths } = await resolvePreparedTask(config, selector);

    await setTaskStage(paths, CR_REVIEW_STAGES.REVIEWING, message);
    await mergeRecord(paths.recordPath, {
        status: 'reviewing',
        updatedAt: nowIsoString()
    });
    await addTaskEvent(paths, 'review_started', {
        requestId
    });

    return {
        ok: true,
        requestId,
        stage: CR_REVIEW_STAGES.REVIEWING,
        records: paths
    };
}

async function finalizeCrReviewTask(config, selector, reviewInput, hooks = {}) {
    const {
        requestId,
        paths,
        context
    } = await resolvePreparedTask(config, selector);
    const request = {
        ...(context.request || {}),
        requestId,
        taskId: (context.request && context.request.taskId) || requestId
    };
    const snapshot = context.snapshot || request.mergeRequestSnapshot || {};
    const mrInfo = context.mrInfo || buildMrInfoFromSnapshot(request) || {};
    const publish = {
        ...normalizePublishOptions(config, context.request || {}),
        ...(context.publish && typeof context.publish === 'object' ? context.publish : {})
    };
    const repoSetup = context.repoSetup || null;
    const diffArtifacts = context.diffArtifacts || {};
    const knowledgeContext = context.knowledgeContext || {
        output: context.knowledge || {},
        sources: [],
        policies: {}
    };
    const reportProgress = async (stage, message, extra = {}) => {
        await setTaskStage(paths, stage, message, extra);

        if (typeof hooks.onProgress === 'function') {
            await hooks.onProgress({
                stage,
                message,
                ...extra
            });
        }
    };
    let currentStage = CR_REVIEW_STAGES.REVIEWING;

    try {
        await reportProgress(currentStage, '审计结果已返回，正在归一化并应用评审策略。');
        await writeJson(paths.reviewInputPath, reviewInput);

        const reviewExecutionResult = {
            parsed: extractReviewPayload(reviewInput)
        };
        const normalizedReviewResult = normalizeReviewResult(reviewExecutionResult.parsed, diffArtifacts, {
            ...request,
            mergeRequestSnapshot: snapshot
        });
        const languageViolations = validateReviewResultLanguage(normalizedReviewResult);

        if (languageViolations.length) {
            const languageError = new Error(`评审结果包含英文叙述，已拒绝发布。请使用中文重试。违规字段：${languageViolations.slice(0, 8).join(', ')}`);
            languageError.reviewCode = CR_REVIEW_ERROR_CODES.OUTPUT_INVALID;
            languageError.field = languageViolations[0];
            languageError.hint = '请确保 summary/risk/scope/findings/repositoryInsights 使用简体中文；仅代码标识符、路径、URL 可保留英文。';
            languageError.context = {
                language: 'zh-CN',
                violationCount: languageViolations.length,
                violations: languageViolations.slice(0, 20)
            };
            throw languageError;
        }
        const policyResult = applyReviewPolicies(normalizedReviewResult, knowledgeContext, request);
        const reviewResult = policyResult.reviewResult;

        await addTaskEvent(paths, 'review_completed', {
            overall: reviewResult.overall,
            findingCount: Array.isArray(reviewResult.findings) ? reviewResult.findings.length : 0
        });

        currentStage = CR_REVIEW_STAGES.RENDERING_REPORT;
        await reportProgress(currentStage, '正在生成评审报告与评论素材。');

        const mrUrl = mrInfo.web_url || (request.mergeRequest ? request.mergeRequest.url : '');
        const inlinePlan = publish.inlineComments
            ? planInlineComments(config, diffArtifacts || {}, snapshot, reviewResult.findings)
            : {
                commentable: [],
                fallbackFindings: Array.isArray(reviewResult.findings) ? reviewResult.findings.slice() : [],
                skippedFindings: []
            };
        const inlineDiscussions = inlinePlan.commentable.map((item) => ({
            finding: {
                title: item.finding.title,
                severity: item.finding.severity,
                file: item.finding.file,
                line: item.finding.line,
                lineSide: item.finding.lineSide
            },
            body: buildInlineDiscussionMarkdown({
                finding: item.finding,
                taskId: request.taskId || request.requestId || '',
                toolName: publish.toolName
            }),
            position: item.position
        }));
        const mrNoteMarkdown = buildMergeRequestNoteMarkdown({
            request: {
                mergeRequest: request.mergeRequest || {},
                mentions: request.mentions || [],
                flags: request.flags || {}
            },
            mrInfo,
            reviewResult,
            taskId: request.taskId || request.requestId || '',
            toolName: publish.toolName,
            knowledge: knowledgeContext.output,
            policy: policyResult.policy,
            output: knowledgeContext && knowledgeContext.policies ? knowledgeContext.policies.output : {},
            inlineComments: {
                publishedCount: 0,
                skippedCount: inlinePlan.skippedFindings.length,
                fallbackFindings: inlinePlan.fallbackFindings,
                skippedFindings: inlinePlan.skippedFindings
            }
        });
        let report = {
            mrNoteMarkdown,
            shortConclusion: buildShortConclusion(reviewResult),
            gitlabNote: {
                published: false,
                id: 0,
                url: mrUrl,
                mrUrl
            },
            inlineComments: {
                publishedCount: 0,
                skippedCount: inlinePlan.skippedFindings.length,
                comments: [],
                fallbackFindingCount: inlinePlan.fallbackFindings.length
            }
        };
        let commentsResult = {
            summaryNote: {
                enabled: Boolean(publish.summaryNote),
                body: mrNoteMarkdown,
                published: false,
                id: 0,
                url: mrUrl,
                mrUrl
            },
            inlineDiscussions,
            inlineComments: {
                publishedCount: 0,
                skippedCount: inlinePlan.skippedFindings.length,
                fallbackFindings: inlinePlan.fallbackFindings,
                skippedFindings: inlinePlan.skippedFindings
            }
        };

        if (publish.gitlabComment) {
            const skipReason = resolvePublishSkipReason(config, request);

            if (skipReason) {
                commentsResult = {
                    ...commentsResult,
                    summaryNote: {
                        ...commentsResult.summaryNote,
                        skipReason
                    },
                    inlineComments: {
                        ...commentsResult.inlineComments,
                        skipReason
                    }
                };
                report = {
                    ...report,
                    gitlabNote: {
                        ...report.gitlabNote,
                        skipReason
                    }
                };
            } else {
                currentStage = CR_REVIEW_STAGES.PUBLISHING_GITLAB_NOTE;
                await reportProgress(currentStage, '正在发布 GitLab 评论。');

                const publishedComments = await publishGitlabComments(
                    config,
                    request,
                    snapshot,
                    mrInfo,
                    diffArtifacts,
                    reviewResult,
                    knowledgeContext,
                    policyResult,
                    publish
                );

                commentsResult = {
                    summaryNote: publishedComments.summaryNote,
                    inlineDiscussions: publishedComments.inlineDiscussions,
                    inlineComments: publishedComments.inlineComments
                };
                report = {
                    ...report,
                    gitlabNote: buildGitlabNoteInfo(publishedComments.summaryNote, mrUrl),
                    inlineComments: {
                        publishedCount: publishedComments.inlineComments.publishedCount,
                        skippedCount: publishedComments.inlineComments.skippedCount,
                        comments: publishedComments.inlineDiscussions,
                        fallbackFindingCount: Array.isArray(publishedComments.inlineComments.fallbackFindings)
                            ? publishedComments.inlineComments.fallbackFindings.length
                            : 0
                    }
                };
            }
        }

        await writeJson(paths.commentsPath, commentsResult);

        const result = {
            ok: true,
            requestId,
            stage: CR_REVIEW_STAGES.COMPLETED,
            snapshot: buildSnapshotSummary(snapshot),
            mrInfo,
            repoSetup,
            diffArtifacts,
            knowledge: knowledgeContext.output || {},
            reviewInput,
            reviewResult,
            policy: policyResult.policy,
            report,
            comments: commentsResult,
            records: paths,
            metrics: {
                durationMs: resolveDurationMs(context.preparedAt),
                changedFiles: Array.isArray(diffArtifacts.changedFiles) ? diffArtifacts.changedFiles.length : 0,
                diffTruncated: Boolean(diffArtifacts.diffTruncated),
                maxDiffChars: diffArtifacts.limits ? diffArtifacts.limits.maxDiffChars : config.reviewRuntime.maxDiffChars,
                maxChangedFiles: diffArtifacts.limits ? diffArtifacts.limits.maxChangedFiles : config.reviewRuntime.maxChangedFiles
            }
        };

        await writeJson(paths.resultPath, result);
        await mergeRecord(paths.recordPath, {
            status: 'completed',
            completedAt: nowIsoString(),
            resultSummary: {
                overall: reviewResult.overall,
                summary: reviewResult.summary,
                findingCount: Array.isArray(reviewResult.findings) ? reviewResult.findings.length : 0
            },
            metrics: result.metrics,
            commentArtifacts: {
                gitlabPublishRequested: Boolean(publish.gitlabComment),
                gitlabPublished: Boolean(report.gitlabNote && report.gitlabNote.published),
                summaryNoteEnabled: Boolean(commentsResult.summaryNote && commentsResult.summaryNote.enabled),
                inlinePreparedCount: Array.isArray(commentsResult.inlineDiscussions) ? commentsResult.inlineDiscussions.length : 0,
                inlineSkippedCount: commentsResult.inlineComments ? commentsResult.inlineComments.skippedCount || 0 : 0
            }
        });
        await setTaskStage(paths, CR_REVIEW_STAGES.COMPLETED, 'CR skill 执行完成。');

        return result;
    } catch (error) {
        const failureResult = buildFailureResult(request, currentStage, error);
        failureResult.records = paths;
        await mergeRecord(paths.recordPath, {
            status: 'failed',
            failedStage: currentStage,
            updatedAt: nowIsoString()
        });
        await writeJson(paths.errorPath, failureResult.error);
        await setTaskStage(paths, CR_REVIEW_STAGES.FAILED, `任务失败：${failureResult.error.message}`, {
            failedStage: currentStage
        });
        return failureResult;
    }
}

async function failCrReviewTask(config, selector, failureInput) {
    let resolvedTask;

    try {
        resolvedTask = await resolvePreparedTask(config, selector);
    } catch (error) {
        const requestId = String(selector || '').trim();
        const paths = buildRecorderPaths(config, requestId);
        const failureError = normalizeFailurePayload(requestId, CR_REVIEW_STAGES.FAILED, failureInput);

        if (requestId) {
            await writeJson(paths.errorPath, failureError);
        }

        return {
            ok: false,
            requestId,
            stage: CR_REVIEW_STAGES.FAILED,
            error: failureError,
            records: paths
        };
    }

    const {
        requestId,
        paths,
        context
    } = resolvedTask;
    const failedStage = failureInput && failureInput.stage
        ? failureInput.stage
        : ((await readJson(paths.statePath, {})).stage || CR_REVIEW_STAGES.REVIEWING);
    const failureError = normalizeFailurePayload(requestId, failedStage, failureInput);

    await writeJson(paths.errorPath, failureError);
    await mergeRecord(paths.recordPath, {
        status: 'failed',
        failedStage,
        error: failureError,
        failedAt: nowIsoString(),
        updatedAt: nowIsoString()
    });
    await setTaskStage(paths, CR_REVIEW_STAGES.FAILED, `任务失败：${failureError.message}`, {
        failedStage
    });
    await addTaskEvent(paths, 'review_failed', {
        requestId,
        failedStage,
        message: failureError.message
    });

    return {
        ok: false,
        requestId,
        stage: failedStage,
        error: failureError,
        records: paths
    };
}

module.exports = {
    buildMrInfoFromSnapshot,
    failCrReviewTask,
    finalizeCrReviewTask,
    normalizeReviewResult,
    prepareCrReviewContext,
    prepareCrReviewTask,
    prepareCrSkillContext: prepareCrReviewContext,
    prepareCrSkillTask: prepareCrReviewTask,
    resolvePreparedTask,
    startCrReviewTask
};
