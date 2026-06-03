const CR_REVIEW_MODES = {
    MR_DIFF: 'mr-diff',
    MR_IMPACT: 'mr-impact',
    REPO_FLOW: 'repo-flow'
};

const CR_REVIEW_STAGES = {
    VALIDATING_INPUT: 'validating_input',
    LOADING_MR: 'loading_mr',
    FREEZING_SNAPSHOT: 'freezing_snapshot',
    PREPARING_REPO: 'preparing_repo',
    COLLECTING_DIFF: 'collecting_diff',
    LOADING_KNOWLEDGE: 'loading_knowledge',
    PREPARED: 'prepared',
    REVIEWING: 'reviewing',
    RENDERING_REPORT: 'rendering_report',
    PUBLISHING_GITLAB_NOTE: 'publishing_gitlab_note',
    COMPLETED: 'completed',
    FAILED: 'failed'
};

const CR_REVIEW_ERROR_CODES = {
    INVALID_REQUEST: 'INVALID_REQUEST',
    INVALID_MR_URL: 'INVALID_MR_URL',
    MISSING_MENTIONS: 'MISSING_MENTIONS',
    INVALID_MODE: 'INVALID_MODE',
    MISSING_FOCUS: 'MISSING_FOCUS',
    NETWORK_UNAVAILABLE: 'NETWORK_UNAVAILABLE',
    SNAPSHOT_FAILED: 'SNAPSHOT_FAILED',
    GITLAB_REQUEST_FAILED: 'GITLAB_REQUEST_FAILED',
    REPO_PREPARE_FAILED: 'REPO_PREPARE_FAILED',
    DIFF_COLLECTION_FAILED: 'DIFF_COLLECTION_FAILED',
    KNOWLEDGE_LOAD_FAILED: 'KNOWLEDGE_LOAD_FAILED',
    MODEL_TIMEOUT: 'MODEL_TIMEOUT',
    MODEL_FAILED: 'MODEL_FAILED',
    OUTPUT_INVALID: 'OUTPUT_INVALID',
    REPORT_RENDER_FAILED: 'REPORT_RENDER_FAILED',
    UNKNOWN_ERROR: 'UNKNOWN_ERROR'
};

function normalizeReviewMode(value, options = {}) {
    const fallback = options.fallback || CR_REVIEW_MODES.MR_IMPACT;
    const strict = Boolean(options.strict);
    const normalizedValue = String(value || '').trim().toLowerCase();

    if (!normalizedValue) {
        return strict ? null : fallback;
    }

    if (Object.values(CR_REVIEW_MODES).includes(normalizedValue)) {
        return normalizedValue;
    }

    if (normalizedValue === 'diff') {
        return CR_REVIEW_MODES.MR_DIFF;
    }

    if (normalizedValue === 'impact') {
        return CR_REVIEW_MODES.MR_IMPACT;
    }

    if (['repo', 'full-repo', 'full'].includes(normalizedValue)) {
        return CR_REVIEW_MODES.REPO_FLOW;
    }

    return strict ? null : fallback;
}

function buildReviewError(code, message, details = {}) {
    const normalizedCode = code && CR_REVIEW_ERROR_CODES[code]
        ? CR_REVIEW_ERROR_CODES[code]
        : (code || CR_REVIEW_ERROR_CODES.UNKNOWN_ERROR);
    const output = {
        code: normalizedCode,
        message: String(message || '未知错误')
    };

    if (typeof details.retriable === 'boolean') {
        output.retriable = details.retriable;
    }

    if (details.stage) {
        output.stage = details.stage;
    }

    if (details.field) {
        output.field = details.field;
    }

    if (details.hint) {
        output.hint = details.hint;
    }

    if (details.context && typeof details.context === 'object') {
        output.context = details.context;
    }

    return output;
}

module.exports = {
    CR_REVIEW_MODES,
    CR_REVIEW_ERROR_CODES,
    CR_REVIEW_STAGES,
    buildReviewError,
    normalizeReviewMode,
    CR_SKILL_ERROR_CODES: CR_REVIEW_ERROR_CODES,
    CR_SKILL_STAGES: CR_REVIEW_STAGES,
    buildSkillError: buildReviewError
};
