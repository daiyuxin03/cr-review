const {
    buildRecorderPaths,
    createExecutionRecorder
} = require('./execution-recorder');
const {
    CR_REVIEW_MODES,
    CR_REVIEW_ERROR_CODES,
    CR_REVIEW_STAGES,
    buildReviewError,
    normalizeReviewMode
} = require('./contracts');
const {
    loadCrReviewSkillConfig
} = require('./runtime-config');
const {
    normalizeMentions,
    normalizeMergeRequest,
    normalizeMergeRequestSnapshot,
    parseMergeRequestUrl,
    validateReviewRequest
} = require('./request-validator');
const {
    buildUsageExample,
    hasImplicitCrIntent,
    parseFlags,
    parseReviewRequestFromText,
    startsWithTrigger
} = require('./request-parser');
const {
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
} = require('./gitlab-client');
const {
    buildInlineDiscussionMarkdown,
    buildMergeRequestNoteMarkdown
} = require('./renderers');
const {
    buildKnowledgePromptBlock,
    resolveKnowledgeContext,
    validateKnowledgeProfileFile
} = require('./knowledge-loader');
const {
    buildMrInfoFromSnapshot,
    failCrReviewTask,
    finalizeCrReviewTask,
    normalizeReviewResult,
    prepareCrReviewContext,
    prepareCrReviewTask,
    resolvePreparedTask,
    startCrReviewTask
} = require('./review-executor');
const {
    cleanupRepositoryWorkspace,
    collectDiffArtifacts,
    prepareMergeRequestRepository
} = require('./repo-cache');

module.exports = {
    CR_REVIEW_ERROR_CODES,
    CR_REVIEW_MODES,
    CR_REVIEW_STAGES,
    CR_SKILL_ERROR_CODES: CR_REVIEW_ERROR_CODES,
    CR_SKILL_STAGES: CR_REVIEW_STAGES,
    buildApiUrl,
    buildInlineDiscussionMarkdown,
    buildKnowledgePromptBlock,
    buildMergeRequestNoteMarkdown,
    buildMergeRequestSnapshot,
    buildMrInfoFromSnapshot,
    buildRecorderPaths,
    buildReviewError,
    buildSkillError: buildReviewError,
    buildUsageExample,
    cleanupRepositoryWorkspace,
    collectDiffArtifacts,
    createExecutionRecorder,
    createMergeRequestDiscussion,
    createMergeRequestNote,
    failCrReviewTask,
    finalizeCrReviewTask,
    freezeMergeRequestSnapshot,
    getGitlabHeaders,
    getMergeRequest,
    getProjectById,
    hasImplicitCrIntent,
    loadCrReviewSkillConfig,
    normalizeMentions,
    normalizeMergeRequest,
    normalizeMergeRequestSnapshot,
    normalizeReviewMode,
    normalizeReviewResult,
    parseFlags,
    parseMergeRequestUrl,
    parseReviewRequestFromText,
    prepareCrReviewContext,
    prepareCrReviewTask,
    prepareCrSkillContext: prepareCrReviewContext,
    prepareCrSkillTask: prepareCrReviewTask,
    prepareMergeRequestRepository,
    requestGitlab,
    resolveGitlabRuntimeOptions,
    resolveKnowledgeContext,
    resolvePreparedTask,
    startCrReviewTask,
    startsWithTrigger,
    validateKnowledgeProfileFile,
    validateReviewRequest,
    validateSkillRequest: validateReviewRequest
};
