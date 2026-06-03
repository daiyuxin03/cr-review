const {
    normalizeSeverity
} = require('./knowledge-loader');

function normalizeString(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function mapOverallToText(overall) {
    if (overall === 'block') {
        return '阻塞';
    }

    if (overall === 'approve') {
        return '通过';
    }

    return '建议修改';
}

function mapSeverityToText(severity) {
    return normalizeSeverity(severity, 'P2');
}

function mapReviewModeToText(reviewMode) {
    if (reviewMode === 'mr-diff') {
        return '仅 Diff';
    }

    if (reviewMode === 'repo-flow') {
        return '全仓流程';
    }

    return '变更影响';
}

function buildFindingLocationText(item = {}) {
    const filePath = item.file ? normalizeString(item.file) : '';
    const line = Number.isFinite(Number(item.line)) && Number(item.line) > 0
        ? Math.floor(Number(item.line))
        : 0;
    const side = item.lineSide === 'old' ? 'old' : 'new';

    if (!filePath && !line) {
        return '';
    }

    if (!line) {
        return filePath;
    }

    return `${filePath}:${side}:${line}`;
}

function escapeMarkdownInline(value) {
    return normalizeString(value)
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\|/g, '\\|')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]')
        .replace(/\*/g, '\\*')
        .replace(/_/g, '\\_');
}

function trimText(value, maxLength) {
    return normalizeString(value);
}

function getMentionNames(mentions = []) {
    return mentions.map((item) => {
        if (!item) {
            return '';
        }

        if (typeof item === 'string') {
            return item.trim();
        }

        if (typeof item.name === 'string' && item.name.trim()) {
            return item.name.trim();
        }

        if (typeof item.id === 'string' && item.id.trim()) {
            return item.id.trim();
        }

        return '';
    }).filter(Boolean).join('、');
}

function buildMergeRequestTitle(mergeRequest = {}, mrInfo = {}) {
    if (mrInfo.references && mrInfo.references.full) {
        return mrInfo.references.full;
    }

    if (mergeRequest.projectPath && mergeRequest.iid) {
        return `${mergeRequest.projectPath}!${mergeRequest.iid}`;
    }

    if (mrInfo.iid && mrInfo.title) {
        return `!${mrInfo.iid} ${mrInfo.title}`;
    }

    if (mrInfo.iid) {
        return `!${mrInfo.iid}`;
    }

    if (mrInfo.title) {
        return mrInfo.title;
    }

    return 'Merge Request';
}

function buildMergeRequestNoteMarkdown(payload = {}) {
    const request = payload.request || {};
    const mergeRequest = request.mergeRequest || {};
    const flags = request.flags || {};
    const mrInfo = payload.mrInfo || {};
    const reviewResult = payload.reviewResult || {};
    const knowledge = payload.knowledge || {};
    const policy = payload.policy || {};
    const output = payload.output || {};
    const findings = Array.isArray(reviewResult.findings) ? reviewResult.findings : [];
    const inlineComments = payload.inlineComments && typeof payload.inlineComments === 'object'
        ? payload.inlineComments
        : {};
    const inlinePublishedCount = Number.isFinite(Number(inlineComments.publishedCount))
        ? Math.floor(Number(inlineComments.publishedCount))
        : 0;
    const fallbackFindings = Array.isArray(inlineComments.fallbackFindings)
        ? inlineComments.fallbackFindings
        : findings;
    const displayFindings = inlinePublishedCount > 0 ? fallbackFindings : findings;
    const repositoryInsights = Array.isArray(reviewResult.repositoryInsights) ? reviewResult.repositoryInsights : [];
    const evidence = Array.isArray(reviewResult.evidence) ? reviewResult.evidence : [];
    const knowledgeSources = knowledge && Array.isArray(knowledge.sources) ? knowledge.sources : [];
    const policyAdjustments = Array.isArray(policy.adjustments) ? policy.adjustments : [];
    const suppressedFindings = Array.isArray(policy.suppressedFindings) ? policy.suppressedFindings : [];
    const title = buildMergeRequestTitle(mergeRequest, mrInfo);
    const mrUrl = mrInfo.web_url || mergeRequest.url || '';
    const mentionNames = getMentionNames(request.mentions || []) || '(未提供)';
    const toolName = payload.toolName || 'cr-review';
    const generatedAt = payload.generatedAt || new Date().toISOString();
    const taskId = payload.taskId || '';
    const noteStyle = output.noteStyle === 'compact' ? 'compact' : 'standard';
    const includeKnowledgeSources = Boolean(output.includeKnowledgeSources);
    const lines = [];

    lines.push(`## 🤖 ${toolName} 自动评审`);
    lines.push('');
    lines.push(`- MR：${mrUrl ? `[${escapeMarkdownInline(title)}](${mrUrl})` : escapeMarkdownInline(title)}`);
    lines.push(`- 结论：**${mapOverallToText(reviewResult.overall)}**`);
    lines.push(`- 模式：${escapeMarkdownInline(mapReviewModeToText(reviewResult.reviewMode))}`);
    lines.push(`- 评审对象：${escapeMarkdownInline(mentionNames)}`);
    lines.push(`- 关注点：${escapeMarkdownInline(flags.focus || '未显式指定')}`);
    lines.push(`- 行评论：${inlinePublishedCount > 0 ? `已写入 ${inlinePublishedCount} 条` : '未写入'}`);

    if (taskId) {
        lines.push(`- 任务 ID：${escapeMarkdownInline(taskId)}`);
    }

    lines.push('');

    if (reviewResult.summary) {
        lines.push('### 摘要');
        lines.push('');
        lines.push(`- ${escapeMarkdownInline(trimText(reviewResult.summary, 500))}`);
        lines.push('');
    }

    if (reviewResult.risk) {
        lines.push('### 风险判断');
        lines.push('');
        lines.push(`- ${escapeMarkdownInline(trimText(reviewResult.risk, 800))}`);
        lines.push('');
    }

    if (reviewResult.scope) {
        lines.push('### 评审范围');
        lines.push('');
        lines.push(`- ${escapeMarkdownInline(trimText(reviewResult.scope, 400))}`);
        lines.push('');
    }

    if (policyAdjustments.length) {
        lines.push('### 门禁调整');
        lines.push('');
        policyAdjustments.forEach((item) => {
            lines.push(`- ${escapeMarkdownInline(trimText(item, 240))}`);
        });
        lines.push('');
    }

    lines.push(`### 风险明细（${displayFindings.length} 条）`);
    lines.push('');

    if (inlinePublishedCount > 0 && !displayFindings.length) {
        lines.push('- 具体问题已写入 MR 行评论。');
        lines.push('');
    } else if (!displayFindings.length) {
        lines.push('- 未发现明确阻塞问题。');
        lines.push('');
    } else {
        displayFindings.forEach((item, index) => {
            lines.push(`${index + 1}. **[${mapSeverityToText(item.severity)}] ${escapeMarkdownInline(trimText(item.title, 160))}**`);

            const findingLocation = buildFindingLocationText(item);

            if (findingLocation) {
                lines.push(`   - 位置：${escapeMarkdownInline(trimText(findingLocation, 240))}`);
            }

            if (item.reason) {
                lines.push(`   - 原因：${escapeMarkdownInline(trimText(item.reason, 500))}`);
            }

            if (item.suggestion) {
                lines.push(`   - 建议：${escapeMarkdownInline(trimText(item.suggestion, 500))}`);
            }

            lines.push('');
        });
    }

    if (repositoryInsights.length && noteStyle !== 'compact') {
        lines.push('### 仓库级观察');
        lines.push('');
        repositoryInsights.forEach((item) => {
            lines.push(`- ${escapeMarkdownInline(trimText(item, 240))}`);
        });
        lines.push('');
    }

    if (evidence.length && noteStyle !== 'compact') {
        lines.push('### 证据');
        lines.push('');
        evidence.forEach((item) => {
            lines.push(`- ${escapeMarkdownInline(trimText(item, 240))}`);
        });
        lines.push('');
    }

    if (includeKnowledgeSources && knowledgeSources.length) {
        lines.push('### 命中的仓库规则');
        lines.push('');
        knowledgeSources.forEach((item) => {
            const description = [item.label, item.sourcePath].filter(Boolean).join(' / ');
            lines.push(`- ${escapeMarkdownInline(trimText(item.title || item.id, 160))}${description ? `（${escapeMarkdownInline(trimText(description, 160))}）` : ''}`);
        });
        lines.push('');
    }

    if (suppressedFindings.length && noteStyle !== 'compact') {
        lines.push('### 已抑制噪声');
        lines.push('');
        suppressedFindings.forEach((item) => {
            lines.push(`- ${escapeMarkdownInline(trimText(item.finding && item.finding.title ? item.finding.title : item.ruleId, 160))}${item.reason ? `：${escapeMarkdownInline(trimText(item.reason, 120))}` : ''}`);
        });
        lines.push('');
    }

    if (reviewResult.nextAction) {
        lines.push('### 后续建议');
        lines.push('');
        lines.push(`- ${escapeMarkdownInline(trimText(reviewResult.nextAction, 500))}`);
        lines.push('');
    }

    lines.push('---');
    lines.push(`> 本评论由 ${toolName} 自动生成，生成时间：${generatedAt}`);

    return lines.join('\n');
}

function buildInlineDiscussionMarkdown(payload = {}) {
    const finding = payload.finding || {};
    const taskId = payload.taskId || '';
    const toolName = payload.toolName || 'cr-review';
    const lines = [];

    lines.push(`**[${mapSeverityToText(finding.severity)}] ${escapeMarkdownInline(trimText(finding.title || '未命名问题', 160))}**`);
    lines.push('');

    if (finding.reason) {
        lines.push(`- 原因：${escapeMarkdownInline(trimText(finding.reason, 800))}`);
    }

    if (finding.suggestion) {
        lines.push(`- 建议：${escapeMarkdownInline(trimText(finding.suggestion, 800))}`);
    }

    if (taskId) {
        lines.push(`- 任务 ID：${escapeMarkdownInline(taskId)}`);
    }

    lines.push('');
    lines.push(`> 由 ${toolName} 自动生成`);
    return lines.join('\n');
}

module.exports = {
    buildInlineDiscussionMarkdown,
    buildMergeRequestNoteMarkdown,
    normalizeString
};
