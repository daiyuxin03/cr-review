const fs = require('fs');
const path = require('path');
const { toSafePathSegment } = require('./utils/fs-json');

const KNOWLEDGE_DIRECTORIES = ['rules', 'modules'];
const OVERALL_RANK = {
    approve: 0,
    comment: 1,
    block: 2
};
const SEVERITY_ALIASES = {
    p0: 'P0',
    critical: 'P0',
    blocker: 'P0',
    p1: 'P1',
    high: 'P1',
    p2: 'P2',
    medium: 'P2',
    p3: 'P3',
    low: 'P3'
};

function normalizeSlash(value) {
    return String(value || '').replace(/\\/g, '/');
}

function normalizeText(value) {
    return String(value || '').trim();
}

function normalizeArray(value) {
    if (Array.isArray(value)) {
        return value.map((item) => normalizeText(item)).filter(Boolean);
    }

    if (typeof value !== 'string') {
        return [];
    }

    return value
        .split(/[\n,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function normalizeNumber(value, fallback = 0) {
    if (Number.isFinite(Number(value))) {
        return Math.floor(Number(value));
    }

    return fallback;
}

function normalizeBoolean(value, fallback = false) {
    if (typeof value === 'boolean') {
        return value;
    }

    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();

        if (['true', '1', 'yes', 'y', 'on'].includes(normalized)) {
            return true;
        }

        if (['false', '0', 'no', 'n', 'off'].includes(normalized)) {
            return false;
        }
    }

    return fallback;
}

function normalizeReviewModeList(value) {
    return normalizeArray(value).map((item) => item.toLowerCase());
}

function normalizeSeverity(value, fallback = '') {
    const normalized = normalizeText(value).toLowerCase();
    return SEVERITY_ALIASES[normalized] || fallback;
}

function normalizeSeverityKey(value, fallback = '') {
    const normalized = normalizeSeverity(value, '');
    return normalized ? normalized.toLowerCase() : fallback;
}

function formatSeverityForDisplay(value) {
    const normalized = normalizeSeverity(value, '');
    return normalized || normalizeText(value).toUpperCase();
}

function normalizeSeverityList(value) {
    return normalizeArray(value)
        .map((item) => normalizeSeverityKey(item, ''))
        .filter(Boolean);
}

function normalizeOverall(value, fallback = '') {
    const normalized = normalizeText(value).toLowerCase();

    if (Object.prototype.hasOwnProperty.call(OVERALL_RANK, normalized)) {
        return normalized;
    }

    return fallback;
}

function normalizePathPatterns(value) {
    return normalizeArray(value).map((item) => normalizeSlash(item));
}

function normalizeApplyWhen(rawApplyWhen = {}) {
    if (!rawApplyWhen || typeof rawApplyWhen !== 'object' || Array.isArray(rawApplyWhen)) {
        return {
            modes: [],
            focusKeywords: [],
            filePatterns: [],
            pathPrefixes: []
        };
    }

    return {
        modes: normalizeReviewModeList(rawApplyWhen.modes),
        focusKeywords: normalizeArray(rawApplyWhen.focusKeywords || rawApplyWhen.focus || rawApplyWhen.keywords)
            .map((item) => item.toLowerCase()),
        filePatterns: normalizePathPatterns(rawApplyWhen.filePatterns || rawApplyWhen.paths || rawApplyWhen.files),
        pathPrefixes: normalizePathPatterns(rawApplyWhen.pathPrefixes || rawApplyWhen.prefixes)
    };
}

function safeReadJson(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') {
            return null;
        }

        throw new Error(`知识库配置读取失败：${filePath}，${error.message}`);
    }
}

function safeReadText(filePath) {
    try {
        return fs.readFileSync(filePath, 'utf8');
    } catch (error) {
        if (error.code === 'ENOENT') {
            return '';
        }

        throw new Error(`知识库文件读取失败：${filePath}，${error.message}`);
    }
}

function fileExists(targetPath) {
    try {
        fs.accessSync(targetPath, fs.constants.F_OK);
        return true;
    } catch (_error) {
        return false;
    }
}

function parseFrontMatter(content) {
    const text = String(content || '');

    if (!text.startsWith('---\n')) {
        return {
            meta: {},
            body: text
        };
    }

    const lines = text.split('\n');
    const endIndex = lines.findIndex((line, index) => index > 0 && line.trim() === '---');

    if (endIndex <= 0) {
        return {
            meta: {},
            body: text
        };
    }

    const meta = {};
    const metaLines = lines.slice(1, endIndex);

    metaLines.forEach((line) => {
        const trimmedLine = line.trim();

        if (!trimmedLine || trimmedLine.startsWith('#')) {
            return;
        }

        const separatorIndex = trimmedLine.indexOf(':');

        if (separatorIndex <= 0) {
            return;
        }

        const key = trimmedLine.slice(0, separatorIndex).trim();
        const rawValue = trimmedLine.slice(separatorIndex + 1).trim();

        if (!key) {
            return;
        }

        if (/^(true|false)$/i.test(rawValue)) {
            meta[key] = /^true$/i.test(rawValue);
            return;
        }

        if (/^-?\d+$/.test(rawValue)) {
            meta[key] = Number(rawValue);
            return;
        }

        meta[key] = rawValue;
    });

    return {
        meta,
        body: lines.slice(endIndex + 1).join('\n').trim()
    };
}

function walkMarkdownFiles(dirPath) {
    if (!fileExists(dirPath)) {
        return [];
    }

    const output = [];
    const entries = fs.readdirSync(dirPath, {
        withFileTypes: true
    });

    entries.forEach((entry) => {
        const absolutePath = path.join(dirPath, entry.name);

        if (entry.isDirectory()) {
            output.push(...walkMarkdownFiles(absolutePath));
            return;
        }

        if (entry.isFile() && /\.md$/i.test(entry.name)) {
            output.push(absolutePath);
        }
    });

    return output.sort();
}

function globToRegExp(pattern) {
    const escaped = normalizeSlash(pattern)
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '::DOUBLE_STAR::')
        .replace(/\*/g, '[^/]*')
        .replace(/::DOUBLE_STAR::/g, '.*')
        .replace(/\?/g, '[^/]');

    return new RegExp(`^${escaped}$`);
}

function matchesAnyFilePattern(filePath, patterns = []) {
    const normalizedFilePath = normalizeSlash(filePath);

    return patterns.some((pattern) => {
        if (!pattern) {
            return false;
        }

        if (pattern.endsWith('/')) {
            return normalizedFilePath.startsWith(pattern);
        }

        return globToRegExp(pattern).test(normalizedFilePath);
    });
}

function matchesAnyPrefix(filePath, prefixes = []) {
    const normalizedFilePath = normalizeSlash(filePath);
    return prefixes.some((prefix) => normalizedFilePath.startsWith(prefix));
}

function extractChangedPaths(changedFiles = []) {
    return changedFiles.map((line) => {
        const parts = String(line || '').split('\t').filter(Boolean);
        return normalizeSlash(parts[parts.length - 1] || '');
    }).filter(Boolean);
}

function buildRootLabel(rootInfo) {
    if (rootInfo.origin === 'repo-local') {
        return 'repo-local';
    }

    if (rootInfo.layer === 'global') {
        return 'global';
    }

    if (rootInfo.layer === 'host') {
        return `host:${rootInfo.host}`;
    }

    if (rootInfo.layer === 'repo') {
        return `repo:${rootInfo.projectPath}`;
    }

    return `namespace:${rootInfo.projectPath}`;
}

function buildKnowledgeRoots(config, context) {
    const roots = [];
    const knowledgeBasesDir = config.reviewRuntime.knowledgeBasesDir;
    const hostSegment = toSafePathSegment(context.request.mergeRequest.host);
    const projectSegments = context.request.mergeRequest.projectPath.split('/').map((item) => toSafePathSegment(item));
    const hostBaseDir = path.join(knowledgeBasesDir, hostSegment);

    roots.push({
        origin: 'external',
        layer: 'global',
        layerWeight: 0,
        rootPath: path.join(knowledgeBasesDir, '_global'),
        profilePath: path.join(knowledgeBasesDir, '_global', 'profile.json'),
        host: context.request.mergeRequest.host,
        projectPath: context.request.mergeRequest.projectPath
    });

    roots.push({
        origin: 'external',
        layer: 'host',
        layerWeight: 10,
        rootPath: hostBaseDir,
        profilePath: path.join(hostBaseDir, 'profile.json'),
        host: context.request.mergeRequest.host,
        projectPath: context.request.mergeRequest.projectPath
    });

    let currentDir = hostBaseDir;
    projectSegments.forEach((segment, index) => {
        currentDir = path.join(currentDir, segment);
        const isRepoLayer = index === projectSegments.length - 1;

        roots.push({
            origin: 'external',
            layer: isRepoLayer ? 'repo' : 'namespace',
            layerWeight: isRepoLayer ? 40 : (20 + index * 5),
            rootPath: currentDir,
            profilePath: path.join(currentDir, 'profile.json'),
            host: context.request.mergeRequest.host,
            projectPath: context.request.mergeRequest.projectPath
        });
    });

    if (config.reviewRuntime.enableRepoLocalProfile && context.repoSetup && context.repoSetup.worktreeDir) {
        const seen = new Set();

        (config.reviewRuntime.repoProfileFilenames || ['.cr-skill/profile.json']).forEach((relativeFilePath) => {
            const normalizedRelativePath = normalizeSlash(relativeFilePath);
            const absolutePath = path.resolve(context.repoSetup.worktreeDir, relativeFilePath);
            const rootPath = path.dirname(absolutePath);

            if (seen.has(rootPath)) {
                return;
            }

            seen.add(rootPath);
            roots.push({
                origin: 'repo-local',
                layer: 'repo-local',
                layerWeight: 60,
                rootPath,
                profilePath: absolutePath,
                host: context.request.mergeRequest.host,
                projectPath: context.request.mergeRequest.projectPath,
                relativeProfilePath: normalizedRelativePath
            });
        });
    }

    return roots;
}

function normalizeKnowledgeDocument(rawDocument, rootInfo, defaults = {}) {
    const fileValue = normalizeText(rawDocument.file || rawDocument.path);
    const title = normalizeText(rawDocument.title || defaults.title || fileValue || defaults.id || '');
    const id = normalizeText(rawDocument.id || defaults.id || title || fileValue || '');
    const inlineContent = typeof rawDocument.content === 'string'
        ? rawDocument.content.trim()
        : '';
    const applyWhen = normalizeApplyWhen(rawDocument.applyWhen || {
        modes: rawDocument.modes,
        focusKeywords: rawDocument.focusKeywords || rawDocument.focus,
        filePatterns: rawDocument.filePatterns || rawDocument.paths,
        pathPrefixes: rawDocument.pathPrefixes || rawDocument.prefixes
    });

    return {
        id: id || `knowledge-${Date.now()}`,
        title: title || '未命名规则',
        type: normalizeText(rawDocument.type || defaults.type || 'rule') || 'rule',
        priority: normalizeNumber(rawDocument.priority, normalizeNumber(defaults.priority, 0)),
        enabled: normalizeBoolean(
            rawDocument.enabled,
            defaults.enabled === undefined ? true : normalizeBoolean(defaults.enabled, true)
        ),
        summary: normalizeText(rawDocument.summary || defaults.summary),
        applyWhen,
        filePath: fileValue ? path.resolve(rootInfo.rootPath, fileValue) : '',
        relativePath: fileValue ? normalizeSlash(fileValue) : '',
        inlineContent,
        source: {
            origin: rootInfo.origin,
            layer: rootInfo.layer,
            label: buildRootLabel(rootInfo)
        }
    };
}

function materializeKnowledgeDocument(rawDocument, rootInfo, defaults = {}) {
    const normalized = normalizeKnowledgeDocument(rawDocument, rootInfo, defaults);
    let content = normalized.inlineContent;

    if (!content && normalized.filePath) {
        if (!fileExists(normalized.filePath)) {
            throw new Error(`知识库规则文件不存在：${normalized.filePath}`);
        }

        const fileContent = safeReadText(normalized.filePath);
        const parsedFileContent = parseFrontMatter(fileContent);
        const merged = normalizeKnowledgeDocument({
            ...parsedFileContent.meta,
            ...rawDocument,
            file: rawDocument.file || rawDocument.path || normalized.relativePath,
            content: parsedFileContent.body || fileContent
        }, rootInfo, defaults);

        return {
            ...merged,
            content: normalizeText(parsedFileContent.body || fileContent),
            sourcePath: merged.relativePath || normalizeSlash(path.relative(rootInfo.rootPath, normalized.filePath))
        };
    }

    return {
        ...normalized,
        content: normalizeText(content),
        sourcePath: normalized.relativePath
    };
}

function discoverKnowledgeDocuments(rootInfo) {
    const output = [];

    KNOWLEDGE_DIRECTORIES.forEach((directoryName) => {
        const targetDir = path.join(rootInfo.rootPath, directoryName);
        const files = walkMarkdownFiles(targetDir);

        files.forEach((filePath) => {
            const fileContent = safeReadText(filePath);
            const parsed = parseFrontMatter(fileContent);
            const relativePath = normalizeSlash(path.relative(rootInfo.rootPath, filePath));

            output.push(materializeKnowledgeDocument({
                ...parsed.meta,
                file: relativePath,
                content: parsed.body || fileContent,
                type: parsed.meta.type || directoryName.slice(0, -1)
            }, rootInfo, {
                id: relativePath,
                title: path.basename(filePath, path.extname(filePath)),
                type: directoryName.slice(0, -1)
            }));
        });
    });

    return output;
}

function normalizeKnowledgeProfile(rawProfile, rootInfo) {
    const profile = rawProfile && typeof rawProfile === 'object' && !Array.isArray(rawProfile)
        ? rawProfile
        : {};
    const documents = []
        .concat(Array.isArray(profile.knowledge) ? profile.knowledge : [])
        .concat(Array.isArray(profile.rules) ? profile.rules : []);

    return {
        repository: {
            name: normalizeText(profile.repository && profile.repository.name),
            summary: normalizeText(
                (profile.repository && profile.repository.summary)
                || profile.summary
            )
        },
        prompts: {
            prepend: normalizeText(profile.prompts && profile.prompts.prepend),
            append: normalizeText(profile.prompts && profile.prompts.append)
        },
        gates: {
            minOverall: normalizeOverall(profile.gates && profile.gates.minOverall, ''),
            blockOnSeverities: normalizeSeverityList(profile.gates && profile.gates.blockOnSeverities),
            commentOnSeverities: normalizeSeverityList(profile.gates && profile.gates.commentOnSeverities),
            requireEvidenceCount: normalizeNumber(profile.gates && profile.gates.requireEvidenceCount, 0)
        },
        output: {
            noteStyle: normalizeText(profile.output && profile.output.noteStyle) || '',
            includeKnowledgeSources: normalizeBoolean(
                profile.output && profile.output.includeKnowledgeSources,
                false
            ),
            maxKnowledgeSources: normalizeNumber(profile.output && profile.output.maxKnowledgeSources, 3)
        },
        suppressions: Array.isArray(profile.suppressions) ? profile.suppressions.map((item, index) => ({
            id: normalizeText(item && item.id) || `${buildRootLabel(rootInfo)}-suppression-${index + 1}`,
            titleIncludes: normalizeArray(item && item.titleIncludes).map((value) => value.toLowerCase()),
            reasonIncludes: normalizeArray(item && item.reasonIncludes).map((value) => value.toLowerCase()),
            filePatterns: normalizePathPatterns(item && (item.filePatterns || item.paths)),
            severities: normalizeSeverityList(item && item.severities),
            modes: normalizeReviewModeList(item && item.modes),
            focusKeywords: normalizeArray(item && (item.focusKeywords || item.focus)).map((value) => value.toLowerCase()),
            expiresAt: normalizeText(item && item.expiresAt),
            reason: normalizeText(item && item.reason),
            enabled: normalizeBoolean(item && item.enabled, true),
            source: {
                origin: rootInfo.origin,
                layer: rootInfo.layer,
                label: buildRootLabel(rootInfo)
            }
        })) : [],
        documents: documents.map((item, index) => materializeKnowledgeDocument(item, rootInfo, {
            id: `profile-${index + 1}`,
            type: 'rule'
        }))
    };
}

function loadKnowledgeRoot(rootInfo) {
    if (!fileExists(rootInfo.rootPath) && !fileExists(rootInfo.profilePath)) {
        return null;
    }

    const rawProfile = safeReadJson(rootInfo.profilePath) || {};
    const profile = normalizeKnowledgeProfile(rawProfile, rootInfo);
    const discoveredDocuments = discoverKnowledgeDocuments(rootInfo);
    const dedupeMap = new Map();

    [...discoveredDocuments, ...profile.documents].forEach((item) => {
        if (!item || !item.enabled || !item.content) {
            return;
        }

        const dedupeKey = `${item.id}::${item.sourcePath || item.title}`;

        if (!dedupeMap.has(dedupeKey)) {
            dedupeMap.set(dedupeKey, item);
        }
    });

    return {
        ...rootInfo,
        label: buildRootLabel(rootInfo),
        repository: profile.repository,
        prompts: profile.prompts,
        gates: profile.gates,
        output: profile.output,
        suppressions: profile.suppressions,
        documents: Array.from(dedupeMap.values())
    };
}

function matchKnowledgeDocument(document, matchContext) {
    const reasons = [];
    const applyWhen = document.applyWhen || {};

    if (applyWhen.modes && applyWhen.modes.length) {
        if (!applyWhen.modes.includes(matchContext.mode)) {
            return null;
        }

        reasons.push(`mode:${matchContext.mode}`);
    }

    if (applyWhen.focusKeywords && applyWhen.focusKeywords.length) {
        const matchedFocus = applyWhen.focusKeywords.find((keyword) => matchContext.focusText.includes(keyword));

        if (!matchedFocus) {
            return null;
        }

        reasons.push(`focus:${matchedFocus}`);
    }

    if (applyWhen.filePatterns && applyWhen.filePatterns.length) {
        const matchedPattern = applyWhen.filePatterns.find((pattern) => {
            return matchContext.changedPaths.some((changedPath) => matchesAnyFilePattern(changedPath, [pattern]));
        });

        if (!matchedPattern) {
            return null;
        }

        reasons.push(`file:${matchedPattern}`);
    }

    if (applyWhen.pathPrefixes && applyWhen.pathPrefixes.length) {
        const matchedPrefix = applyWhen.pathPrefixes.find((prefix) => {
            return matchContext.changedPaths.some((changedPath) => matchesAnyPrefix(changedPath, [prefix]));
        });

        if (!matchedPrefix) {
            return null;
        }

        reasons.push(`prefix:${matchedPrefix}`);
    }

    if (!reasons.length) {
        reasons.push('default');
    }

    const score = document.priority
        + (reasons.some((item) => item.startsWith('focus:')) ? 25 : 0)
        + (reasons.some((item) => item.startsWith('file:') || item.startsWith('prefix:')) ? 20 : 0)
        + (reasons.some((item) => item.startsWith('mode:')) ? 10 : 0);

    return {
        reasons,
        score
    };
}

function trimText(value, maxLength) {
    const text = String(value || '').trim();

    if (!maxLength || text.length <= maxLength) {
        return text;
    }

    return `${text.slice(0, Math.max(0, maxLength - 3))}...`;
}

function mergePolicyData(roots = []) {
    const gates = {
        minOverall: '',
        blockOnSeverities: [],
        commentOnSeverities: [],
        requireEvidenceCount: 0
    };
    const output = {
        noteStyle: '',
        includeKnowledgeSources: false,
        maxKnowledgeSources: 3
    };
    const prompts = {
        prepend: [],
        append: []
    };
    const suppressions = [];
    const repositorySummaries = [];

    roots
        .slice()
        .sort((left, right) => left.layerWeight - right.layerWeight)
        .forEach((root) => {
            if (root.repository && root.repository.summary) {
                repositorySummaries.push({
                    label: root.label,
                    summary: root.repository.summary
                });
            }

            if (root.prompts && root.prompts.prepend) {
                prompts.prepend.push({
                    label: root.label,
                    text: root.prompts.prepend
                });
            }

            if (root.prompts && root.prompts.append) {
                prompts.append.push({
                    label: root.label,
                    text: root.prompts.append
                });
            }

            if (root.gates && root.gates.minOverall) {
                if (!gates.minOverall || OVERALL_RANK[root.gates.minOverall] > OVERALL_RANK[gates.minOverall]) {
                    gates.minOverall = root.gates.minOverall;
                }
            }

            if (root.gates && root.gates.blockOnSeverities) {
                gates.blockOnSeverities = Array.from(new Set(
                    gates.blockOnSeverities.concat(root.gates.blockOnSeverities)
                ));
            }

            if (root.gates && root.gates.commentOnSeverities) {
                gates.commentOnSeverities = Array.from(new Set(
                    gates.commentOnSeverities.concat(root.gates.commentOnSeverities)
                ));
            }

            if (root.gates && root.gates.requireEvidenceCount > gates.requireEvidenceCount) {
                gates.requireEvidenceCount = root.gates.requireEvidenceCount;
            }

            if (root.output && root.output.noteStyle) {
                output.noteStyle = root.output.noteStyle;
            }

            if (root.output && typeof root.output.includeKnowledgeSources === 'boolean') {
                output.includeKnowledgeSources = root.output.includeKnowledgeSources;
            }

            if (root.output && root.output.maxKnowledgeSources > 0) {
                output.maxKnowledgeSources = root.output.maxKnowledgeSources;
            }

            if (Array.isArray(root.suppressions) && root.suppressions.length) {
                suppressions.push(...root.suppressions.filter((item) => item.enabled));
            }
        });

    return {
        gates,
        output,
        prompts,
        suppressions,
        repositorySummaries
    };
}

function renderKnowledgePrompt(context) {
    const lines = [];
    const prompts = context.policies.prompts || {
        prepend: [],
        append: []
    };

    if (!context.sources.length && !prompts.prepend.length && !prompts.append.length) {
        return '';
    }

    lines.push('# 仓库扩展规则');

    if (context.policies.repositorySummaries.length) {
        lines.push('## 仓库背景');
        context.policies.repositorySummaries.forEach((item) => {
            lines.push(`- [${item.label}] ${item.summary}`);
        });
    }

    if (prompts.prepend.length) {
        lines.push('## 评审前置要求');
        prompts.prepend.forEach((item) => {
            lines.push(`### ${item.label}`);
            lines.push(item.text);
        });
    }

    if (context.sources.length) {
        lines.push('## 命中的项目规则');
        context.sources.forEach((item, index) => {
            lines.push(`### ${index + 1}. ${item.title}`);
            lines.push(`- 来源：${item.label}`);
            lines.push(`- 命中原因：${item.matchReasons.join('；')}`);
            lines.push(item.content);
        });
    }

    if (context.policies.gates.minOverall || context.policies.gates.blockOnSeverities.length || context.policies.gates.commentOnSeverities.length) {
        lines.push('## 结论门禁');

        if (context.policies.gates.minOverall) {
            lines.push(`- 最低结论：${context.policies.gates.minOverall}`);
        }

        if (context.policies.gates.blockOnSeverities.length) {
            lines.push(`- 命中以下严重级别时至少 block：${context.policies.gates.blockOnSeverities.map((item) => formatSeverityForDisplay(item)).join(', ')}`);
        }

        if (context.policies.gates.commentOnSeverities.length) {
            lines.push(`- 命中以下严重级别时至少 comment：${context.policies.gates.commentOnSeverities.map((item) => formatSeverityForDisplay(item)).join(', ')}`);
        }
    }

    if (context.policies.suppressions.length) {
        lines.push('## 已知抑制规则');
        context.policies.suppressions.slice(0, 5).forEach((item) => {
            lines.push(`- [${item.source.label}] ${item.id}${item.reason ? `：${item.reason}` : ''}`);
        });
    }

    if (prompts.append.length) {
        lines.push('## 额外说明');
        prompts.append.forEach((item) => {
            lines.push(`### ${item.label}`);
            lines.push(item.text);
        });
    }

    return lines.join('\n\n').trim();
}

function buildKnowledgeOutput(context) {
    return {
        roots: context.roots.map((item) => ({
            label: item.label,
            origin: item.origin,
            layer: item.layer,
            rootPath: item.origin === 'repo-local'
                ? item.relativeProfilePath || normalizeSlash(path.relative(context.repoRoot, item.rootPath))
                : item.rootPath,
            documentCount: item.documents.length,
            suppressionCount: item.suppressions.length
        })),
        selectedCount: context.sources.length,
        totalChars: context.totalChars,
        maxKnowledgeChars: context.maxKnowledgeChars,
        maxKnowledgeItems: context.maxKnowledgeItems,
        sources: context.sources.map((item) => ({
            id: item.id,
            title: item.title,
            type: item.type,
            label: item.label,
            sourcePath: item.sourcePath,
            priority: item.priority,
            score: item.score,
            truncated: item.truncated,
            matchReasons: item.matchReasons
        })),
        policies: {
            gates: context.policies.gates,
            output: context.policies.output,
            suppressions: context.policies.suppressions.map((item) => ({
                id: item.id,
                label: item.source.label,
                reason: item.reason,
                filePatterns: item.filePatterns,
                severities: item.severities
            }))
        }
    };
}

function resolveKnowledgeContext(config, context) {
    const roots = buildKnowledgeRoots(config, context)
        .map((root) => loadKnowledgeRoot(root))
        .filter(Boolean);
    const changedPaths = extractChangedPaths(context.diffArtifacts.changedFiles);
    const matchContext = {
        mode: normalizeText(context.request.flags && context.request.flags.mode).toLowerCase(),
        focusText: `${normalizeText(context.request.flags && context.request.flags.focus)} ${normalizeText(context.mrInfo && context.mrInfo.title)}`.toLowerCase(),
        changedPaths
    };
    const candidates = [];

    roots.forEach((root) => {
        root.documents.forEach((document) => {
            const matched = matchKnowledgeDocument(document, matchContext);

            if (!matched) {
                return;
            }

            candidates.push({
                ...document,
                label: root.label,
                rootLabel: root.label,
                layerWeight: root.layerWeight,
                score: root.layerWeight + matched.score,
                matchReasons: matched.reasons,
                sourcePath: document.sourcePath || document.relativePath || ''
            });
        });
    });

    candidates.sort((left, right) => right.score - left.score || right.priority - left.priority || left.title.localeCompare(right.title));

    const selectedSources = [];
    let totalChars = 0;

    candidates.forEach((item) => {
        if (selectedSources.length >= config.reviewRuntime.maxKnowledgeItems) {
            return;
        }

        const remainingChars = config.reviewRuntime.maxKnowledgeChars - totalChars;

        if (remainingChars <= 0) {
            return;
        }

        const maxContentChars = remainingChars;
        const trimmedContent = trimText(item.content, maxContentChars);
        const usedChars = trimmedContent.length;

        if (!trimmedContent) {
            return;
        }

        selectedSources.push({
            ...item,
            content: trimmedContent,
            truncated: trimmedContent.length < item.content.length,
            usedChars
        });
        totalChars += usedChars;
    });

    const policies = mergePolicyData(roots);
    const knowledgeContext = {
        repoRoot: context.repoSetup && context.repoSetup.worktreeDir ? context.repoSetup.worktreeDir : '',
        roots,
        sources: selectedSources,
        totalChars,
        maxKnowledgeChars: config.reviewRuntime.maxKnowledgeChars,
        maxKnowledgeItems: config.reviewRuntime.maxKnowledgeItems,
        policies
    };

    knowledgeContext.promptText = renderKnowledgePrompt(knowledgeContext);
    knowledgeContext.output = buildKnowledgeOutput(knowledgeContext);
    knowledgeContext.changedPaths = changedPaths;
    return knowledgeContext;
}

function buildKnowledgePromptBlock(knowledgeContext) {
    return knowledgeContext && knowledgeContext.promptText
        ? knowledgeContext.promptText
        : '';
}

function validateKnowledgeProfileFile(filePath) {
    const absolutePath = path.resolve(process.cwd(), filePath);
    const rootPath = path.dirname(absolutePath);
    const rootInfo = {
        origin: 'manual',
        layer: 'manual',
        layerWeight: 0,
        rootPath,
        profilePath: absolutePath,
        host: '',
        projectPath: ''
    };
    const rawProfile = safeReadJson(absolutePath);

    if (!rawProfile) {
        throw new Error(`知识库配置不存在：${absolutePath}`);
    }

    const normalized = normalizeKnowledgeProfile(rawProfile, rootInfo);

    return {
        filePath: absolutePath,
        repository: normalized.repository,
        gates: normalized.gates,
        output: normalized.output,
        suppressions: normalized.suppressions.map((item) => ({
            id: item.id,
            reason: item.reason,
            filePatterns: item.filePatterns
        })),
        knowledgeDocuments: normalized.documents.map((item) => ({
            id: item.id,
            title: item.title,
            sourcePath: item.sourcePath,
            enabled: item.enabled,
            priority: item.priority
        }))
    };
}

module.exports = {
    buildKnowledgePromptBlock,
    extractChangedPaths,
    formatSeverityForDisplay,
    matchesAnyFilePattern,
    normalizeArray,
    normalizeOverall,
    normalizePathPatterns,
    normalizeReviewModeList,
    normalizeSeverity,
    normalizeSeverityKey,
    resolveKnowledgeContext,
    validateKnowledgeProfileFile
};
