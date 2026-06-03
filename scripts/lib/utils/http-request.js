const http = require('http');
const https = require('https');

function requestJson({ method = 'GET', url, headers = {}, body, timeoutMs = 30000 }) {
    const targetUrl = new URL(url);
    const isHttps = targetUrl.protocol === 'https:';
    const requester = isHttps ? https : http;
    const requestBody = body === undefined ? '' : JSON.stringify(body);
    const requestHeaders = {
        Accept: 'application/json',
        ...headers
    };

    if (body !== undefined) {
        requestHeaders['Content-Type'] = 'application/json';
        requestHeaders['Content-Length'] = Buffer.byteLength(requestBody);
    }

    return new Promise((resolve, reject) => {
        const request = requester.request({
            protocol: targetUrl.protocol,
            hostname: targetUrl.hostname,
            port: targetUrl.port || (isHttps ? 443 : 80),
            path: `${targetUrl.pathname}${targetUrl.search}`,
            method,
            headers: requestHeaders
        }, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => {
                const bodyText = Buffer.concat(chunks).toString('utf8');
                let data = null;

                try {
                    data = bodyText ? JSON.parse(bodyText) : null;
                } catch (_error) {
                    data = null;
                }

                resolve({
                    statusCode: response.statusCode || 0,
                    headers: response.headers,
                    bodyText,
                    data
                });
            });
        });

        request.setTimeout(timeoutMs, () => {
            request.destroy(new Error(`请求超时：${timeoutMs}ms`));
        });

        request.on('error', reject);

        if (body !== undefined) {
            request.write(requestBody);
        }

        request.end();
    });
}

module.exports = {
    requestJson
};
