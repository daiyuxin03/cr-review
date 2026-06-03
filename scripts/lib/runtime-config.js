const fs = require('fs');
const path = require('path');

function getEnv(name, defaultValue = '') {
    const value = process.env[name];

    if (typeof value !== 'string') {
        return defaultValue;
    }

    const trimmedValue = value.trim();
    return trimmedValue || defaultValue;
}

function getOptionalEnv(name, defaultValue = '') {
    const normalizedName = typeof name === 'string' ? name.trim() : '';

    if (!normalizedName) {
        return defaultValue;
    }

    return getEnv(normalizedName, defaultValue);
}

function resolvePathFrom(baseDir, targetPath, fallback = baseDir) {
    if (!targetPath) {
        return fallback;
    }

    if (path.isAbsolute(targetPath)) {
        return targetPath;
    }

    return path.resolve(baseDir, targetPath);
}

function readJson(filePath, fallback = {}) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') {
            return fallback;
        }

        throw error;
    }
}

function isPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function collectInlineSecretPaths(value, currentPath = '', collector = []) {
    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            collectInlineSecretPaths(item, `${currentPath}[${index}]`, collector);
        });
        return collector;
    }

    if (!isPlainObject(value)) {
        return collector;
    }

    Object.keys(value).forEach((key) => {
        const nextPath = currentPath ? `${currentPath}.${key}` : key;
        const itemValue = value[key];

        if (key === 'gitlabToken' && typeof itemValue === 'string' && itemValue.trim()) {
            collector.push(nextPath);
        }

        collectInlineSecretPaths(itemValue, nextPath, collector);
    });

    return collector;
}

function assertNoInlineSecrets(config = {}, configPath = '') {
    const inlineSecretPaths = collectInlineSecretPaths(config);

    if (!inlineSecretPaths.length) {
        return;
    }

    const configLabel = configPath ? `配置文件 ${configPath}` : '当前配置';
    throw new Error(
        `${configLabel} 包含明文敏感字段：${inlineSecretPaths.join(', ')}。`
        + ' GitLab Token 只允许通过环境变量注入；请改用 reviewRuntime.gitlabTokenEnv（默认可直接使用 GITLAB_TOKEN）。'
    );
}

function deepMerge(baseValue, overrideValue) {
    if (Array.isArray(baseValue) && Array.isArray(overrideValue)) {
        return overrideValue.slice();
    }

    if (!isPlainObject(baseValue) || !isPlainObject(overrideValue)) {
        return overrideValue === undefined ? baseValue : overrideValue;
    }

    const output = { ...baseValue };

    Object.keys(overrideValue).forEach((key) => {
        output[key] = deepMerge(baseValue[key], overrideValue[key]);
    });

    return output;
}

function migrateLegacyDirectory(legacyPath, targetPath) {
    if (!fs.existsSync(legacyPath) || fs.existsSync(targetPath)) {
        return;
    }

    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.renameSync(legacyPath, targetPath);
}

function resolveDefaultDataDirectory(rootDir, configuredPath, targetRelativePath, legacyRelativePaths = []) {
    if (configuredPath) {
        return resolvePathFrom(rootDir, configuredPath, rootDir);
    }

    const targetPath = resolvePathFrom(rootDir, targetRelativePath, rootDir);

    legacyRelativePaths.forEach((legacyRelativePath) => {
        const legacyPath = resolvePathFrom(rootDir, legacyRelativePath, rootDir);

        try {
            migrateLegacyDirectory(legacyPath, targetPath);
        } catch (_error) {
        }
    });

    if (fs.existsSync(targetPath)) {
        return targetPath;
    }

    for (const legacyRelativePath of legacyRelativePaths) {
        const legacyPath = resolvePathFrom(rootDir, legacyRelativePath, rootDir);

        if (fs.existsSync(legacyPath)) {
            return legacyPath;
        }
    }

    return targetPath;
}

function findSkillConfigPath(skillRoot, explicitConfigPath = '') {
    if (explicitConfigPath) {
        return path.resolve(explicitConfigPath);
    }

    const envConfigPath = getEnv('CR_REVIEW_SKILL_CONFIG_PATH', '');

    if (envConfigPath) {
        return path.resolve(envConfigPath);
    }

    const localConfigPath = path.join(skillRoot, 'config', 'local.json');
    return fs.existsSync(localConfigPath) ? localConfigPath : '';
}

function loadCrReviewSkillConfig(options = {}) {
    const skillRoot = options.skillRoot
        ? path.resolve(options.skillRoot)
        : path.resolve(__dirname, '../..');
    const rootDir = path.resolve(options.rootDir || skillRoot);
    const runtimeBaseDir = options.runtimeBaseDir
        ? path.resolve(options.runtimeBaseDir)
        : skillRoot;
    const defaultConfigPath = path.join(skillRoot, 'config', 'default.json');
    const defaultConfig = readJson(defaultConfigPath, {});
    const localConfigPath = findSkillConfigPath(skillRoot, options.configPath || '');
    const localConfig = localConfigPath ? readJson(localConfigPath, {}) : {};
    assertNoInlineSecrets(defaultConfig, defaultConfigPath);
    assertNoInlineSecrets(localConfig, localConfigPath);
    const overrideConfig = isPlainObject(options.overrides) ? options.overrides : {};
    assertNoInlineSecrets(overrideConfig, 'runtime overrides');
    const mergedConfig = deepMerge(deepMerge(defaultConfig, localConfig), overrideConfig);
    const reviewRuntimeConfig = isPlainObject(mergedConfig.reviewRuntime) ? mergedConfig.reviewRuntime : {};
    const gitlabTokenEnv = typeof reviewRuntimeConfig.gitlabTokenEnv === 'string'
        ? reviewRuntimeConfig.gitlabTokenEnv.trim()
        : 'GITLAB_TOKEN';
    const gitlabToken = getOptionalEnv(gitlabTokenEnv, '');
    const reviewResultSchemaPath = path.join(skillRoot, 'assets', 'review-result.schema.json');

    return {
        rootDir,
        runtimeBaseDir,
        skillRoot,
        configPath: localConfigPath || defaultConfigPath,
        defaultConfigPath,
        localConfigPath,
        skill: {
            rootDir: skillRoot,
            reviewResultSchemaPath,
            promptFiles: [
                path.join(skillRoot, 'SKILL.md'),
                path.join(skillRoot, 'references', 'review-rubric.md'),
                path.join(skillRoot, 'references', 'knowledge-extension.md'),
                path.join(skillRoot, 'references', 'solid-checklist.md'),
                path.join(skillRoot, 'references', 'security-checklist.md'),
                path.join(skillRoot, 'references', 'code-quality-checklist.md'),
                path.join(skillRoot, 'references', 'removal-plan.md')
            ].filter((filePath) => fs.existsSync(filePath))
        },
        reviewRuntime: {
            dataDir: resolveDefaultDataDirectory(
                runtimeBaseDir,
                reviewRuntimeConfig.dataDir,
                './data/features/cr/runtime',
                ['./data/cr-runtime']
            ),
            repoCacheDir: resolvePathFrom(runtimeBaseDir, reviewRuntimeConfig.repoCacheDir || './data/repos-cache', runtimeBaseDir),
            knowledgeBasesDir: resolvePathFrom(runtimeBaseDir, reviewRuntimeConfig.knowledgeBasesDir || './knowledge-bases', runtimeBaseDir),
            gitlabApiBasePath: reviewRuntimeConfig.gitlabApiBasePath || '/api/v4',
            gitlabTokenEnv,
            gitlabToken,
            gitlabDnsTimeoutMs: typeof reviewRuntimeConfig.gitlabDnsTimeoutMs === 'number'
                ? reviewRuntimeConfig.gitlabDnsTimeoutMs
                : 2500,
            preferredCloneProtocol: reviewRuntimeConfig.preferredCloneProtocol || 'https',
            maxDiffChars: typeof reviewRuntimeConfig.maxDiffChars === 'number' ? reviewRuntimeConfig.maxDiffChars : 20000,
            maxChangedFiles: typeof reviewRuntimeConfig.maxChangedFiles === 'number' ? reviewRuntimeConfig.maxChangedFiles : 40,
            maxKnowledgeChars: typeof reviewRuntimeConfig.maxKnowledgeChars === 'number' ? reviewRuntimeConfig.maxKnowledgeChars : 12000,
            maxKnowledgeItems: typeof reviewRuntimeConfig.maxKnowledgeItems === 'number' ? reviewRuntimeConfig.maxKnowledgeItems : 8,
            enableRepoLocalProfile: typeof reviewRuntimeConfig.enableRepoLocalProfile === 'boolean'
                ? reviewRuntimeConfig.enableRepoLocalProfile
                : true,
            repoProfileFilenames: Array.isArray(reviewRuntimeConfig.repoProfileFilenames) && reviewRuntimeConfig.repoProfileFilenames.length
                ? reviewRuntimeConfig.repoProfileFilenames.map((item) => String(item || '').trim()).filter(Boolean)
                : ['.cr-skill/profile.json'],
            defaultPublishGitlabComment: typeof reviewRuntimeConfig.defaultPublishGitlabComment === 'boolean'
                ? reviewRuntimeConfig.defaultPublishGitlabComment
                : Boolean(gitlabToken),
            publishSummaryNote: typeof reviewRuntimeConfig.publishSummaryNote === 'boolean'
                ? reviewRuntimeConfig.publishSummaryNote
                : true,
            publishInlineComments: typeof reviewRuntimeConfig.publishInlineComments === 'boolean'
                ? reviewRuntimeConfig.publishInlineComments
                : true,
            maxInlineCommentCount: typeof reviewRuntimeConfig.maxInlineCommentCount === 'number'
                ? reviewRuntimeConfig.maxInlineCommentCount
                : 6,
            executionRecordDirName: typeof reviewRuntimeConfig.executionRecordDirName === 'string' && reviewRuntimeConfig.executionRecordDirName.trim()
                ? reviewRuntimeConfig.executionRecordDirName.trim()
                : 'jobs',
            lockDirName: typeof reviewRuntimeConfig.lockDirName === 'string' && reviewRuntimeConfig.lockDirName.trim()
                ? reviewRuntimeConfig.lockDirName.trim()
                : 'locks',
            repoLockTimeoutMs: typeof reviewRuntimeConfig.repoLockTimeoutMs === 'number'
                ? reviewRuntimeConfig.repoLockTimeoutMs
                : 120000,
            repoLockRetryMs: typeof reviewRuntimeConfig.repoLockRetryMs === 'number'
                ? reviewRuntimeConfig.repoLockRetryMs
                : 300,
            repoLockStaleMs: typeof reviewRuntimeConfig.repoLockStaleMs === 'number'
                ? reviewRuntimeConfig.repoLockStaleMs
                : 1800000
        }
    };
}

module.exports = {
    getEnv,
    loadCrReviewSkillConfig,
    resolvePathFrom
};
