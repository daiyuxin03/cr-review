const fs = require('fs');
const path = require('path');
const {
    CR_REVIEW_STAGES
} = require('./contracts');
const {
    ensureDir,
    readJson,
    toSafePathSegment,
    writeJson
} = require('./utils/fs-json');

const STAGE_META = {
    [CR_REVIEW_STAGES.VALIDATING_INPUT]: { label: '校验输入', percent: 5 },
    [CR_REVIEW_STAGES.FREEZING_SNAPSHOT]: { label: '冻结快照', percent: 12 },
    [CR_REVIEW_STAGES.LOADING_MR]: { label: '读取 MR', percent: 18 },
    [CR_REVIEW_STAGES.PREPARING_REPO]: { label: '准备仓库', percent: 35 },
    [CR_REVIEW_STAGES.COLLECTING_DIFF]: { label: '采集 Diff', percent: 50 },
    [CR_REVIEW_STAGES.LOADING_KNOWLEDGE]: { label: '加载规则', percent: 62 },
    [CR_REVIEW_STAGES.PREPARED]: { label: '上下文就绪', percent: 70 },
    [CR_REVIEW_STAGES.REVIEWING]: { label: '执行评审', percent: 80 },
    [CR_REVIEW_STAGES.RENDERING_REPORT]: { label: '生成报告', percent: 90 },
    [CR_REVIEW_STAGES.PUBLISHING_GITLAB_NOTE]: { label: '写入评论', percent: 96 },
    [CR_REVIEW_STAGES.COMPLETED]: { label: '已完成', percent: 100 },
    [CR_REVIEW_STAGES.FAILED]: { label: '失败', percent: 100 }
};

function nowIsoString() {
    return new Date().toISOString();
}

function generateRequestId() {
    return `cr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function resolveRequestId(request = {}) {
    const requestId = typeof request.requestId === 'string' && request.requestId.trim()
        ? request.requestId.trim()
        : '';

    return requestId || generateRequestId();
}

function getStageMeta(stage) {
    return STAGE_META[stage] || {
        label: stage || '未知阶段',
        percent: 0
    };
}

function buildStageState(stage, message = '', extra = {}) {
    const meta = getStageMeta(stage);
    return {
        stage,
        label: meta.label,
        percent: meta.percent,
        message: message || '',
        updatedAt: nowIsoString(),
        ...extra
    };
}

function appendJsonLine(filePath, payload) {
    const line = `${JSON.stringify(payload)}\n`;
    return fs.promises.appendFile(filePath, line, 'utf8');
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

function sanitizeRequestForRecord(request = {}) {
    return {
        requestId: request.requestId || '',
        taskId: request.taskId || '',
        adapter: request.adapter || {},
        mergeRequest: request.mergeRequest || {},
        mergeRequestSnapshot: request.mergeRequestSnapshot || {},
        mentions: Array.isArray(request.mentions) ? request.mentions : [],
        workspace: request.workspace || undefined,
        preparedContext: request.preparedContext
            ? {
                snapshot: request.preparedContext.snapshot || undefined,
                mrInfo: request.preparedContext.mrInfo || undefined,
                repoSetup: request.preparedContext.repoSetup || undefined,
                diffArtifacts: request.preparedContext.diffArtifacts
                    ? {
                        diffRange: request.preparedContext.diffArtifacts.diffRange || '',
                        changedFiles: request.preparedContext.diffArtifacts.changedFiles || [],
                        changedPaths: request.preparedContext.diffArtifacts.changedPaths || [],
                        diffTruncated: Boolean(request.preparedContext.diffArtifacts.diffTruncated)
                    }
                    : undefined
            }
            : undefined,
        flags: request.flags || {},
        options: request.options || {},
        publish: request.publish || {},
        rawText: request.rawText || ''
    };
}

function buildRecorderPaths(config, requestId) {
    const baseDir = path.join(
        config.reviewRuntime.dataDir,
        config.reviewRuntime.executionRecordDirName || 'jobs',
        toSafePathSegment(requestId)
    );

    return {
        baseDir,
        requestPath: path.join(baseDir, 'request.json'),
        statePath: path.join(baseDir, 'state.json'),
        recordPath: path.join(baseDir, 'record.json'),
        contextPath: path.join(baseDir, 'context.json'),
        resultPath: path.join(baseDir, 'result.json'),
        reviewInputPath: path.join(baseDir, 'review-input.json'),
        errorPath: path.join(baseDir, 'error.json'),
        commentsPath: path.join(baseDir, 'comments.json'),
        eventsPath: path.join(baseDir, 'events.jsonl')
    };
}

async function createExecutionRecorder(config, request = {}) {
    const requestId = resolveRequestId(request);
    request.requestId = requestId;
    const paths = buildRecorderPaths(config, requestId);
    const { baseDir } = paths;

    await ensureDir(baseDir);
    await writeJson(paths.requestPath, sanitizeRequestForRecord(request));
    await writeJson(paths.recordPath, {
        requestId,
        createdAt: nowIsoString(),
        request: sanitizeRequestForRecord(request)
    });

    const initialState = buildStageState(CR_REVIEW_STAGES.VALIDATING_INPUT, '请求已接收，准备校验输入。');
    await writeJson(paths.statePath, initialState);
    await appendJsonLine(paths.eventsPath, {
        type: 'stage_changed',
        ...initialState
    });

    return {
        requestId,
        paths,
        async setStage(stage, message = '', extra = {}) {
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
        },
        async addEvent(type, payload = {}) {
            const event = {
                type,
                createdAt: nowIsoString(),
                ...payload
            };
            await appendJsonLine(paths.eventsPath, event);
            return event;
        },
        async updateRecord(patch = {}) {
            return mergeRecord(paths.recordPath, {
                ...patch,
                updatedAt: nowIsoString()
            });
        },
        async saveResult(result) {
            await writeJson(paths.resultPath, result);
            await mergeRecord(paths.recordPath, {
                resultSummary: result && result.reviewResult ? {
                    overall: result.reviewResult.overall,
                    summary: result.reviewResult.summary,
                    findingCount: Array.isArray(result.reviewResult.findings) ? result.reviewResult.findings.length : 0
                } : {},
                completedAt: nowIsoString()
            });
        },
        async saveError(error) {
            await writeJson(paths.errorPath, error);
            await mergeRecord(paths.recordPath, {
                failedAt: nowIsoString(),
                error
            });
        },
        async saveComments(comments) {
            await writeJson(paths.commentsPath, comments);
            await mergeRecord(paths.recordPath, {
                comments
            });
        }
    };
}

module.exports = {
    STAGE_META,
    buildStageState,
    buildRecorderPaths,
    createExecutionRecorder,
    resolveRequestId
};
