const dns = require('dns');
const {
    CR_REVIEW_ERROR_CODES
} = require('./contracts');

function buildNetworkError(message, context = {}, options = {}) {
    const error = new Error(message);
    error.reviewCode = CR_REVIEW_ERROR_CODES.NETWORK_UNAVAILABLE;
    error.context = context;
    error.retriable = typeof options.retriable === 'boolean' ? options.retriable : true;
    error.hint = options.hint || '';
    return error;
}

function withTimeout(promise, timeoutMs, onTimeout) {
    if (!Number.isFinite(Number(timeoutMs)) || Number(timeoutMs) <= 0) {
        return promise;
    }

    let timer = null;
    return Promise.race([
        promise.finally(() => {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
        }),
        new Promise((_, reject) => {
            timer = setTimeout(() => {
                const timeoutError = typeof onTimeout === 'function'
                    ? onTimeout()
                    : new Error(`网络预检超时：${timeoutMs}ms`);
                reject(timeoutError);
            }, timeoutMs);
        })
    ]);
}

async function ensureHostResolvable(hostname, options = {}) {
    const normalizedHostname = String(hostname || '').trim();

    if (!normalizedHostname) {
        throw buildNetworkError('缺少 GitLab 域名，无法执行网络预检。', {
            hostname: '',
            reason: 'missing_hostname'
        }, {
            retriable: false,
            hint: '请检查 MR 链接是否完整。'
        });
    }

    try {
        await withTimeout(
            dns.promises.lookup(normalizedHostname),
            options.timeoutMs || 2500,
            () => buildNetworkError(`GitLab 域名解析超时：${normalizedHostname}。`, {
                hostname: normalizedHostname,
                reason: 'dns_lookup_timeout'
            }, {
                hint: '请确认 bot 所在机器的网络/VPN 已连接，并且当前环境具备可用 DNS。'
            })
        );
    } catch (error) {
        if (error && error.reviewCode === CR_REVIEW_ERROR_CODES.NETWORK_UNAVAILABLE) {
            throw error;
        }

        const code = String(error && error.code ? error.code : '').trim();
        const cause = error && error.message ? error.message : String(error || '未知错误');

        if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
            throw buildNetworkError(`GitLab 域名无法解析：${normalizedHostname}。当前运行环境 DNS 不可用，无法访问 GitLab。`, {
                hostname: normalizedHostname,
                reason: 'dns_lookup_failed',
                systemCode: code,
                cause
            }, {
                hint: '请先在 bot 所在机器上确认该域名可解析（例如 ping/nslookup），再重试 CR。'
            });
        }

        throw buildNetworkError(`GitLab 网络预检失败：${normalizedHostname}。${cause}`, {
            hostname: normalizedHostname,
            reason: 'network_preflight_failed',
            systemCode: code,
            cause
        }, {
            hint: '请检查当前运行环境是否具备访问 GitLab 的网络能力。'
        });
    }
}

async function ensureGitlabNetworkReady(origin, options = {}) {
    let hostname = '';

    try {
        hostname = new URL(String(origin || '')).hostname;
    } catch (_error) {
        throw buildNetworkError(`GitLab 地址不合法：${origin || ''}`, {
            origin: String(origin || ''),
            reason: 'invalid_origin'
        }, {
            retriable: false,
            hint: '请检查 MR 链接中的 GitLab 域名是否正确。'
        });
    }

    await ensureHostResolvable(hostname, options);
}

module.exports = {
    ensureGitlabNetworkReady
};
