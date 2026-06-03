const {
    formatSeverityForDisplay,
    matchesAnyFilePattern,
    normalizeArray,
    normalizeOverall,
    normalizeReviewModeList,
    normalizeSeverityKey
} = require('./knowledge-loader');

const OVERALL_RANK = {
    approve: 0,
    comment: 1,
    block: 2
};

function raiseOverall(currentOverall, targetOverall) {
    const currentRank = OVERALL_RANK[currentOverall] ?? 0;
    const targetRank = OVERALL_RANK[targetOverall] ?? currentRank;
    return targetRank > currentRank ? targetOverall : currentOverall;
}

function isSuppressionExpired(rule) {
    if (!rule || !rule.expiresAt) {
        return false;
    }

    const timestamp = Date.parse(rule.expiresAt);

    if (!Number.isFinite(timestamp)) {
        return false;
    }

    return timestamp < Date.now();
}

function matchesTextIncludes(text, includes = []) {
    const normalizedText = String(text || '').toLowerCase();

    if (!includes.length) {
        return true;
    }

    return includes.some((item) => normalizedText.includes(String(item || '').toLowerCase()));
}

function matchesSuppression(rule, finding, context) {
    if (!rule || !rule.enabled || isSuppressionExpired(rule)) {
        return false;
    }

    if (rule.severities && rule.severities.length && !rule.severities.includes(normalizeSeverityKey(finding.severity, ''))) {
        return false;
    }

    const normalizedModes = normalizeReviewModeList(rule.modes);

    if (normalizedModes.length && !normalizedModes.includes(String(context.mode || '').toLowerCase())) {
        return false;
    }

    if (!matchesTextIncludes(finding.title, rule.titleIncludes || [])) {
        return false;
    }

    if (!matchesTextIncludes(finding.reason, rule.reasonIncludes || [])) {
        return false;
    }

    if (Array.isArray(rule.filePatterns) && rule.filePatterns.length) {
        if (!matchesAnyFilePattern(finding.file || '', rule.filePatterns)) {
            return false;
        }
    }

    const focusKeywords = normalizeArray(rule.focusKeywords).map((item) => item.toLowerCase());

    if (focusKeywords.length) {
        const focusText = String(context.focus || '').toLowerCase();

        if (!focusKeywords.some((item) => focusText.includes(item))) {
            return false;
        }
    }

    return true;
}

function applySuppressions(reviewResult, suppressions = [], context = {}) {
    const suppressedFindings = [];
    const findings = Array.isArray(reviewResult.findings) ? reviewResult.findings : [];
    const effectiveFindings = [];

    findings.forEach((finding) => {
        const matchedRule = suppressions.find((rule) => matchesSuppression(rule, finding, context));

        if (!matchedRule) {
            effectiveFindings.push(finding);
            return;
        }

        suppressedFindings.push({
            ruleId: matchedRule.id,
            label: matchedRule.source && matchedRule.source.label ? matchedRule.source.label : '',
            reason: matchedRule.reason || '',
            finding: {
                title: finding.title || '',
                file: finding.file || '',
                severity: formatSeverityForDisplay(finding.severity || '')
            }
        });
    });

    return {
        findings: effectiveFindings,
        suppressedFindings
    };
}

function formatSeverityList(values = []) {
    return values.map((item) => formatSeverityForDisplay(item)).filter(Boolean).join('/');
}

function applyGatePolicies(reviewResult, gates = {}) {
    const adjustments = [];
    const findings = Array.isArray(reviewResult.findings) ? reviewResult.findings : [];
    const severities = new Set(findings.map((item) => normalizeSeverityKey(item.severity, '')).filter(Boolean));
    let overall = normalizeOverall(reviewResult.overall, 'comment') || 'comment';

    if (!findings.length && overall === 'block') {
        overall = 'comment';
        adjustments.push('原始结论为 block，但阻塞项已被抑制规则过滤，自动降为 comment。');
    }

    if (Array.isArray(gates.blockOnSeverities) && gates.blockOnSeverities.some((item) => severities.has(item))) {
        const nextOverall = raiseOverall(overall, 'block');

        if (nextOverall !== overall) {
            adjustments.push(`命中仓库门禁：发现 ${formatSeverityList(gates.blockOnSeverities)} 级问题时结论至少为 block。`);
            overall = nextOverall;
        }
    }

    if (Array.isArray(gates.commentOnSeverities) && gates.commentOnSeverities.some((item) => severities.has(item))) {
        const nextOverall = raiseOverall(overall, 'comment');

        if (nextOverall !== overall) {
            adjustments.push(`命中仓库门禁：发现 ${formatSeverityList(gates.commentOnSeverities)} 级问题时结论至少为 comment。`);
            overall = nextOverall;
        }
    }

    if (gates.minOverall) {
        const normalizedMinOverall = normalizeOverall(gates.minOverall, '');
        const nextOverall = raiseOverall(overall, normalizedMinOverall);

        if (normalizedMinOverall && nextOverall !== overall) {
            adjustments.push(`命中仓库门禁：本仓库最低结论要求为 ${normalizedMinOverall}。`);
            overall = nextOverall;
        }
    }

    if (Number.isFinite(Number(gates.requireEvidenceCount)) && Number(gates.requireEvidenceCount) > 0) {
        const expectedEvidenceCount = Math.floor(Number(gates.requireEvidenceCount));
        const actualEvidenceCount = Array.isArray(reviewResult.evidence) ? reviewResult.evidence.length : 0;

        if (actualEvidenceCount < expectedEvidenceCount && overall === 'approve') {
            overall = 'comment';
            adjustments.push(`命中仓库门禁：证据数量不足（要求 ${expectedEvidenceCount} 条，实际 ${actualEvidenceCount} 条），结论自动降为 comment。`);
        }
    }

    return {
        overall,
        adjustments
    };
}

function applyReviewPolicies(reviewResult, knowledgeContext, request = {}) {
    const suppressions = knowledgeContext && knowledgeContext.policies
        ? knowledgeContext.policies.suppressions || []
        : [];
    const gates = knowledgeContext && knowledgeContext.policies
        ? knowledgeContext.policies.gates || {}
        : {};
    const suppressionResult = applySuppressions(reviewResult, suppressions, {
        mode: request.flags && request.flags.mode ? request.flags.mode : '',
        focus: request.flags && request.flags.focus ? request.flags.focus : ''
    });
    const gatedReviewResult = {
        ...reviewResult,
        findings: suppressionResult.findings
    };
    const gateResult = applyGatePolicies(gatedReviewResult, gates);
    const repositoryInsights = Array.isArray(gatedReviewResult.repositoryInsights)
        ? gatedReviewResult.repositoryInsights.slice()
        : [];

    if (suppressionResult.suppressedFindings.length) {
        repositoryInsights.push(`已按仓库抑制规则过滤 ${suppressionResult.suppressedFindings.length} 条已知噪声问题。`);
    }

    if (gateResult.adjustments.length) {
        repositoryInsights.push(...gateResult.adjustments);
    }

    return {
        reviewResult: {
            ...gatedReviewResult,
            overall: gateResult.overall,
            repositoryInsights
        },
        policy: {
            initialOverall: reviewResult.overall,
            finalOverall: gateResult.overall,
            adjustments: gateResult.adjustments,
            suppressedFindings: suppressionResult.suppressedFindings
        }
    };
}

module.exports = {
    applyReviewPolicies
};
