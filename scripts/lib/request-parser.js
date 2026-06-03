const {
    CR_REVIEW_MODES,
    normalizeReviewMode
} = require('./contracts');
const {
    normalizeMentions,
    parseMergeRequestUrl
} = require('./request-validator');

function startsWithTrigger(text, triggers = []) {
    const normalizedText = String(text || '').trim();

    return triggers.find((trigger) => {
        if (!trigger) {
            return false;
        }

        return normalizedText === trigger || normalizedText.startsWith(`${trigger} `);
    }) || '';
}

function containsUrl(text) {
    return /https?:\/\//.test(String(text || ''));
}

function hasImplicitCrIntent(text) {
    const normalizedText = String(text || '').trim();

    if (!normalizedText.startsWith('@')) {
        return false;
    }

    return containsUrl(normalizedText) || /\b(cr|audit)\b/i.test(normalizedText) || /merge_requests/i.test(normalizedText);
}

function parseFlags(text) {
    const tokens = String(text || '').split(/\s+/).filter(Boolean);
    const flags = {
        rerun: false,
        mode: CR_REVIEW_MODES.MR_IMPACT,
        focus: ''
    };

    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];

        if (token === '--rerun') {
            flags.rerun = true;
            continue;
        }

        if (token === '--mode' && tokens[index + 1] && !tokens[index + 1].startsWith('--')) {
            flags.mode = normalizeReviewMode(tokens[index + 1]);
            index += 1;
            continue;
        }

        if (token.startsWith('--mode=')) {
            flags.mode = normalizeReviewMode(token.split('=').slice(1).join('='));
            continue;
        }

        if (token === '--focus') {
            const focusTokens = [];

            while (tokens[index + 1] && !tokens[index + 1].startsWith('--')) {
                focusTokens.push(tokens[index + 1]);
                index += 1;
            }

            flags.focus = focusTokens.join(' ').trim();
            continue;
        }

        if (token.startsWith('--focus=')) {
            flags.focus = token.slice('--focus='.length).trim();
        }
    }

    return flags;
}

function stripLeadingBotMention(text, mentions = []) {
    const normalizedText = String(text || '').trim();

    if (!normalizedText.startsWith('@')) {
        return mentions;
    }

    if (mentions.length <= 1) {
        return [];
    }

    return mentions.slice(1);
}

function buildUsageExample(trigger) {
    return `${trigger || '/cr'} https://gitlab.cscec3b-iti.com/group/project/-/merge_requests/123 --mode repo-flow --focus 政策入口下单流程`;
}

function parseReviewRequestFromText(context, options = {}) {
    const triggers = Array.isArray(options.commandTriggers) ? options.commandTriggers : [];
    const trigger = startsWithTrigger(context.text, triggers);
    const implicitTrigger = hasImplicitCrIntent(context.text);

    if (!trigger && !implicitTrigger) {
        return {
            handled: false,
            errors: [],
            request: null
        };
    }

    const errors = [];
    const mergeRequest = parseMergeRequestUrl((String(context.text || '').match(/https?:\/\/[^\s]+/g) || [])[0] || '')
        || (() => {
            const matchedLinks = String(context.text || '').match(/https?:\/\/[^\s]+/g) || [];

            for (const link of matchedLinks) {
                const parsed = parseMergeRequestUrl(link);

                if (parsed) {
                    return parsed;
                }
            }

            return null;
        })();
    const rawMentions = normalizeMentions(context.mentions || []);
    const mentions = implicitTrigger ? stripLeadingBotMention(context.text, rawMentions) : rawMentions;
    const flags = parseFlags(context.text);

    if (!mergeRequest) {
        errors.push('缺少合法的 GitLab MR 链接，链接格式需要包含 `/-/merge_requests/数字ID`。');
    }

    if (errors.length) {
        errors.push(`正确示例：${buildUsageExample(trigger || '/cr')}`);
    }

    return {
        handled: true,
        errors,
        request: errors.length ? null : {
            trigger: trigger || '/cr',
            mergeRequest,
            mentions,
            flags,
            rawText: context.text
        }
    };
}

module.exports = {
    buildUsageExample,
    hasImplicitCrIntent,
    parseFlags,
    parseReviewRequestFromText,
    startsWithTrigger
};
