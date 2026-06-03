const {
    CR_REVIEW_MODES,
    CR_REVIEW_ERROR_CODES,
    buildReviewError,
    normalizeReviewMode
} = require('./contracts');

function parseMergeRequestUrl(urlText) {
    const text = String(urlText || '').trim();

    if (!text) {
        return null;
    }

    try {
        const url = new URL(text);
        const match = url.pathname.match(/^(.*)\/-\/merge_requests\/(\d+)\/?$/);

        if (!match) {
            return null;
        }

        const projectPath = match[1].replace(/^\/+|\/+$/g, '');
        const iid = match[2];

        if (!projectPath || !iid) {
            return null;
        }

        return {
            url: `${url.origin}/${projectPath}/-/merge_requests/${iid}`,
            origin: url.origin,
            host: url.host,
            projectPath,
            iid
        };
    } catch (_error) {
        return null;
    }
}

function isPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function pickMentionId(rawMention = {}) {
    if (typeof rawMention.id === 'string' && rawMention.id.trim()) {
        return rawMention.id.trim();
    }

    if (rawMention.id && typeof rawMention.id === 'object') {
        if (typeof rawMention.id.open_id === 'string' && rawMention.id.open_id.trim()) {
            return rawMention.id.open_id.trim();
        }

        if (typeof rawMention.id.user_id === 'string' && rawMention.id.user_id.trim()) {
            return rawMention.id.user_id.trim();
        }

        if (typeof rawMention.id.union_id === 'string' && rawMention.id.union_id.trim()) {
            return rawMention.id.union_id.trim();
        }
    }

    if (typeof rawMention.openId === 'string' && rawMention.openId.trim()) {
        return rawMention.openId.trim();
    }

    return '';
}

function normalizeMentions(rawMentions) {
    if (!Array.isArray(rawMentions)) {
        return [];
    }

    const seen = new Set();

    return rawMentions.reduce((accumulator, item) => {
        let mention;

        if (typeof item === 'string') {
            const trimmedName = item.trim();

            if (!trimmedName) {
                return accumulator;
            }

            mention = {
                id: '',
                name: trimmedName
            };
        } else if (item && typeof item === 'object') {
            const id = pickMentionId(item);
            const name = typeof item.name === 'string'
                ? item.name.trim()
                : '';

            if (!id && !name) {
                return accumulator;
            }

            mention = {
                id,
                name: name || id
            };
        } else {
            return accumulator;
        }

        const dedupeKey = `${mention.id}::${mention.name}`;

        if (seen.has(dedupeKey)) {
            return accumulator;
        }

        seen.add(dedupeKey);
        accumulator.push(mention);
        return accumulator;
    }, []);
}

function normalizeAdapter(rawAdapter = {}) {
    if (!rawAdapter || typeof rawAdapter !== 'object') {
        return {
            type: 'unknown'
        };
    }

    return {
        type: typeof rawAdapter.type === 'string' && rawAdapter.type.trim()
            ? rawAdapter.type.trim()
            : 'unknown',
        sourceMessageId: typeof rawAdapter.sourceMessageId === 'string' ? rawAdapter.sourceMessageId.trim() : '',
        chatId: typeof rawAdapter.chatId === 'string' ? rawAdapter.chatId.trim() : '',
        chatType: typeof rawAdapter.chatType === 'string' ? rawAdapter.chatType.trim() : '',
        senderId: typeof rawAdapter.senderId === 'string' ? rawAdapter.senderId.trim() : ''
    };
}

function normalizeExecutionOptions(rawOptions = {}) {
    if (!rawOptions || typeof rawOptions !== 'object') {
        return {};
    }

    const output = {};

    if (Number.isFinite(Number(rawOptions.maxDiffChars)) && Number(rawOptions.maxDiffChars) > 0) {
        output.maxDiffChars = Math.floor(Number(rawOptions.maxDiffChars));
    }

    if (Number.isFinite(Number(rawOptions.maxChangedFiles)) && Number(rawOptions.maxChangedFiles) > 0) {
        output.maxChangedFiles = Math.floor(Number(rawOptions.maxChangedFiles));
    }

    return output;
}

function normalizePublishOptions(rawPublish = {}) {
    if (!rawPublish || typeof rawPublish !== 'object') {
        return {};
    }

    const output = {};

    if (typeof rawPublish.gitlabComment === 'boolean') {
        output.gitlabComment = rawPublish.gitlabComment;
    }

    if (typeof rawPublish.toolName === 'string' && rawPublish.toolName.trim()) {
        output.toolName = rawPublish.toolName.trim();
    }

    if (typeof rawPublish.summaryNote === 'boolean') {
        output.summaryNote = rawPublish.summaryNote;
    }

    if (typeof rawPublish.inlineComments === 'boolean') {
        output.inlineComments = rawPublish.inlineComments;
    }

    return output;
}

function normalizeWorkspace(rawWorkspace = {}) {
    if (!isPlainObject(rawWorkspace)) {
        return undefined;
    }

    const output = {
        repoDir: typeof rawWorkspace.repoDir === 'string' ? rawWorkspace.repoDir.trim() : '',
        worktreeDir: typeof rawWorkspace.worktreeDir === 'string' ? rawWorkspace.worktreeDir.trim() : '',
        baseRef: typeof rawWorkspace.baseRef === 'string' ? rawWorkspace.baseRef.trim() : '',
        targetRef: typeof rawWorkspace.targetRef === 'string' ? rawWorkspace.targetRef.trim() : '',
        sourceRef: typeof rawWorkspace.sourceRef === 'string' ? rawWorkspace.sourceRef.trim() : '',
        targetSha: typeof rawWorkspace.targetSha === 'string' ? rawWorkspace.targetSha.trim() : '',
        sourceSha: typeof rawWorkspace.sourceSha === 'string' ? rawWorkspace.sourceSha.trim() : '',
        baseSha: typeof rawWorkspace.baseSha === 'string' ? rawWorkspace.baseSha.trim() : '',
        shouldCleanupWorktree: typeof rawWorkspace.shouldCleanupWorktree === 'boolean'
            ? rawWorkspace.shouldCleanupWorktree
            : false
    };

    const hasValue = Object.entries(output).some(([key, value]) => {
        if (key === 'shouldCleanupWorktree') {
            return value === true;
        }

        return Boolean(value);
    });

    return hasValue ? output : undefined;
}

function normalizePreparedContext(rawPreparedContext = {}) {
    if (!isPlainObject(rawPreparedContext)) {
        return undefined;
    }

    const output = {
        snapshot: normalizeMergeRequestSnapshot(rawPreparedContext.snapshot),
        mrInfo: isPlainObject(rawPreparedContext.mrInfo) ? rawPreparedContext.mrInfo : {},
        repoSetup: isPlainObject(rawPreparedContext.repoSetup)
            ? {
                ...rawPreparedContext.repoSetup,
                shouldCleanupWorktree: typeof rawPreparedContext.repoSetup.shouldCleanupWorktree === 'boolean'
                    ? rawPreparedContext.repoSetup.shouldCleanupWorktree
                    : true
            }
            : {},
        diffArtifacts: isPlainObject(rawPreparedContext.diffArtifacts) ? rawPreparedContext.diffArtifacts : {},
        publish: normalizePublishOptions(rawPreparedContext.publish)
    };
    const hasValue = Boolean(
        (output.snapshot && Object.keys(output.snapshot).some((key) => output.snapshot[key]))
        || Object.keys(output.mrInfo).length
        || Object.keys(output.repoSetup).length
        || Object.keys(output.diffArtifacts).length
        || Object.keys(output.publish).length
    );

    return hasValue ? output : undefined;
}

function normalizeMergeRequest(rawInput = {}) {
    const rawMergeRequest = rawInput.mergeRequest && typeof rawInput.mergeRequest === 'object'
        ? rawInput.mergeRequest
        : {};
    const parsedFromTopLevel = parseMergeRequestUrl(rawInput.mrUrl || rawInput.mergeRequestUrl || '');
    const parsedFromObject = parseMergeRequestUrl(rawMergeRequest.url || '');
    const parsedMergeRequest = parsedFromTopLevel || parsedFromObject;
    const origin = typeof rawMergeRequest.origin === 'string' && rawMergeRequest.origin.trim()
        ? rawMergeRequest.origin.trim()
        : (parsedMergeRequest ? parsedMergeRequest.origin : '');
    const host = typeof rawMergeRequest.host === 'string' && rawMergeRequest.host.trim()
        ? rawMergeRequest.host.trim()
        : (parsedMergeRequest ? parsedMergeRequest.host : '');
    const projectPath = typeof rawMergeRequest.projectPath === 'string' && rawMergeRequest.projectPath.trim()
        ? rawMergeRequest.projectPath.trim().replace(/^\/+|\/+$/g, '')
        : (parsedMergeRequest ? parsedMergeRequest.projectPath : '');
    const iid = rawMergeRequest.iid !== undefined && rawMergeRequest.iid !== null
        ? String(rawMergeRequest.iid).trim()
        : (parsedMergeRequest ? parsedMergeRequest.iid : '');
    const url = typeof rawMergeRequest.url === 'string' && rawMergeRequest.url.trim()
        ? rawMergeRequest.url.trim()
        : (parsedMergeRequest ? parsedMergeRequest.url : '');

    return {
        url,
        origin,
        host,
        projectPath,
        iid
    };
}

function isValidMergeRequest(mergeRequest = {}) {
    return Boolean(
        mergeRequest
        && mergeRequest.url
        && mergeRequest.origin
        && mergeRequest.host
        && mergeRequest.projectPath
        && mergeRequest.iid
    );
}

function normalizeMergeRequestSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        return undefined;
    }

    return {
        capturedAt: typeof snapshot.capturedAt === 'string' ? snapshot.capturedAt.trim() : '',
        projectPath: typeof snapshot.projectPath === 'string' ? snapshot.projectPath.trim() : '',
        iid: snapshot.iid !== undefined && snapshot.iid !== null ? String(snapshot.iid).trim() : '',
        projectId: Number.isFinite(Number(snapshot.projectId)) ? Number(snapshot.projectId) : 0,
        targetProjectId: Number.isFinite(Number(snapshot.targetProjectId)) ? Number(snapshot.targetProjectId) : 0,
        sourceProjectId: Number.isFinite(Number(snapshot.sourceProjectId)) ? Number(snapshot.sourceProjectId) : 0,
        title: typeof snapshot.title === 'string' ? snapshot.title.trim() : '',
        webUrl: typeof snapshot.webUrl === 'string' ? snapshot.webUrl.trim() : '',
        references: snapshot.references || null,
        author: snapshot.author || null,
        targetBranch: typeof snapshot.targetBranch === 'string' ? snapshot.targetBranch.trim() : '',
        sourceBranch: typeof snapshot.sourceBranch === 'string' ? snapshot.sourceBranch.trim() : '',
        targetSha: typeof snapshot.targetSha === 'string' ? snapshot.targetSha.trim() : '',
        sourceSha: typeof snapshot.sourceSha === 'string' ? snapshot.sourceSha.trim() : '',
        baseSha: typeof snapshot.baseSha === 'string' ? snapshot.baseSha.trim() : ''
    };
}

function pickFlagsSource(rawInput = {}) {
    return rawInput.flags && typeof rawInput.flags === 'object' && !Array.isArray(rawInput.flags)
        ? rawInput.flags
        : rawInput;
}

function validateReviewRequest(rawInput) {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        return {
            ok: false,
            errors: [
                buildReviewError(
                    CR_REVIEW_ERROR_CODES.INVALID_REQUEST,
                    '请求体必须是 JSON 对象。',
                    {
                        field: 'root',
                        hint: '请传入对象，例如 { "mrUrl": "...", "mentions": [{ "name": "张三" }] }'
                    }
                )
            ]
        };
    }

    const errors = [];
    const mergeRequest = normalizeMergeRequest(rawInput);
    const workspace = normalizeWorkspace(rawInput.workspace);
    const preparedContext = normalizePreparedContext(rawInput.preparedContext);
    const rawFlags = pickFlagsSource(rawInput);
    const mentions = normalizeMentions(rawInput.mentions);
    const normalizedMode = normalizeReviewMode(rawFlags.mode, { strict: true });
    const flags = {
        rerun: Boolean(rawFlags.rerun),
        mode: normalizedMode || CR_REVIEW_MODES.MR_IMPACT,
        focus: typeof rawFlags.focus === 'string' ? rawFlags.focus.trim() : ''
    };

    const hasExplicitMergeRequestInput = Boolean(
        rawInput.mrUrl
        || rawInput.mergeRequestUrl
        || (rawInput.mergeRequest && Object.keys(rawInput.mergeRequest).length)
    );

    if (hasExplicitMergeRequestInput && !isValidMergeRequest(mergeRequest)) {
        errors.push(buildReviewError(
            CR_REVIEW_ERROR_CODES.INVALID_MR_URL,
            '缺少合法的 GitLab MR 链接，格式必须包含 `/-/merge_requests/数字ID`。',
            {
                field: rawInput.mergeRequest ? 'mergeRequest' : 'mrUrl',
                hint: '示例：https://git.example.com/group/project/-/merge_requests/123'
            }
        ));
    }

    if (!normalizedMode && rawFlags.mode !== undefined) {
        errors.push(buildReviewError(
            CR_REVIEW_ERROR_CODES.INVALID_MODE,
            '不支持的审计模式。',
            {
                field: 'mode',
                hint: `可选值：${Object.values(CR_REVIEW_MODES).join(' / ')}`
            }
        ));
    }

    if (flags.mode === CR_REVIEW_MODES.REPO_FLOW && !flags.focus) {
        errors.push(buildReviewError(
            CR_REVIEW_ERROR_CODES.MISSING_FOCUS,
            '`repo-flow` 模式要求提供 focus。',
            {
                field: 'focus',
                hint: '示例：下单链路风控 / 登录鉴权流程 / 支付状态回写'
            }
        ));
    }

    if (errors.length) {
        return {
            ok: false,
            errors
        };
    }

    return {
        ok: true,
        value: {
            requestId: typeof rawInput.requestId === 'string' && rawInput.requestId.trim()
                ? rawInput.requestId.trim()
                : '',
            taskId: typeof rawInput.taskId === 'string' && rawInput.taskId.trim()
                ? rawInput.taskId.trim()
                : '',
            adapter: normalizeAdapter(rawInput.adapter),
            mergeRequest,
            mergeRequestSnapshot: normalizeMergeRequestSnapshot(rawInput.mergeRequestSnapshot),
            mentions,
            workspace,
            preparedContext,
            flags,
            options: normalizeExecutionOptions(rawInput.options),
            publish: normalizePublishOptions(rawInput.publish),
            rawText: typeof rawInput.rawText === 'string' ? rawInput.rawText : ''
        }
    };
}

module.exports = {
    isPlainObject,
    normalizeMentions,
    normalizeMergeRequest,
    normalizeMergeRequestSnapshot,
    normalizePreparedContext,
    normalizeWorkspace,
    parseMergeRequestUrl,
    validateReviewRequest,
    validateSkillRequest: validateReviewRequest
};
