/**
 * HTTP Utilities, Security Headers & Session Payload Sanitizer
 */

const fs = require('fs');

const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer'
};

const IGNORED_COOKIE_PREFIXES = [
    '_ga', '_gid', '_gat', '_gcl', '_fbp', '_fbc', '_utm',
    'amp', '__utma', '__utmb', '__utmc', '__utmz', 'nid', 'consent', 'ide'
];

function sendJson(res, code, body) {
    res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
}

function sendFile(res, file, type) {
    fs.readFile(file, (err, data) => {
        if (err) {
            res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain' });
            return res.end('Not found');
        }
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type });
        res.end(data);
    });
}

function readBody(req, maxBytes = 5 * 1024 * 1024) {
    return new Promise(resolve => {
        const chunks = [];
        let size = 0;
        let overflow = false;
        req.on('data', c => {
            size += c.length;
            if (size <= maxBytes) chunks.push(c);
            else overflow = true;
        });
        req.on('end', () => {
            if (overflow) return resolve({ _error: 'Payload terlalu besar (> 5MB).' });
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch {
                resolve({});
            }
        });
    });
}

function isAllowedRequest(req, port) {
    const host = (req.headers.host || '').toLowerCase();
    const okHost = host === `localhost:${port}` || host === `127.0.0.1:${port}` || host === `[::1]:${port}`;
    if (!okHost) return false;
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) {
        return false;
    }
    return true;
}

function filterEssentialCookies(rawCookies) {
    if (!rawCookies) return '';
    if (typeof rawCookies === 'string') {
        return rawCookies.split(';').map(c => c.trim()).filter(Boolean).filter(c => {
            const eqIdx = c.indexOf('=');
            const name = (eqIdx !== -1 ? c.substring(0, eqIdx) : c).trim().toLowerCase();
            return !IGNORED_COOKIE_PREFIXES.some(p => name.startsWith(p));
        }).join('; ');
    }
    if (Array.isArray(rawCookies)) {
        return rawCookies.filter(c => !IGNORED_COOKIE_PREFIXES.some(p => (c.name || '').toLowerCase().startsWith(p)));
    }
    return '';
}

function cleanSessionPayload(payload) {
    let data = payload;
    if (typeof data === 'string') {
        const trimmed = data.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            data = JSON.parse(trimmed);
        } else {
            return { cookies: filterEssentialCookies(trimmed), _savedAt: new Date().toISOString() };
        }
    }
    if (Array.isArray(data)) {
        const essential = filterEssentialCookies(data);
        const result = { cookies: essential, _savedAt: new Date().toISOString() };
        for (const c of essential) {
            if (c.name === 'authToken' && c.value) result.authToken = c.value;
            if (c.name === 'authSikd' && c.value) result.authSikd = c.value;
        }
        return result;
    }
    if (typeof data !== 'object' || !data) throw new Error('Payload sesi tidak valid');

    const cleaned = {};
    const skipKeys = new Set(['_grecaptcha', '__darkreader__wasEnabledForHost']);
    for (const [k, v] of Object.entries(data)) {
        if (skipKeys.has(k)) continue;
        if (k === 'cookies') {
            const f = filterEssentialCookies(v);
            if (f && f.length > 0) cleaned.cookies = f;
        } else if (v !== undefined && v !== null) {
            cleaned[k] = v;
        }
    }
    cleaned._savedAt = new Date().toISOString();
    return cleaned;
}

module.exports = {
    sendJson,
    sendFile,
    readBody,
    isAllowedRequest,
    filterEssentialCookies,
    cleanSessionPayload
};
