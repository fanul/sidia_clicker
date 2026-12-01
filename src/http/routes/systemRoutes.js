/**
 * System, Health, Stats, Pool Control & Legacy Session Routes
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { readEvents } = require('../../../tracker');
const { getAccount, saveAccountSession } = require('../../../db');
const { isVecLoaded } = require('../../db/connection');
const { sendJson, readBody, cleanSessionPayload } = require('../helpers');

const ROOT_DIR = path.join(__dirname, '..', '..', '..');
const SESSION_FILE = path.join(ROOT_DIR, 'data', 'session.json');

function getChromeExecutable() {
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    const candidates = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null
    ].filter(Boolean);
    return candidates.find(c => fs.existsSync(c)) || null;
}

function launchMimicAuth(pool) {
    const chrome = getChromeExecutable();
    if (!chrome) return false;
    try {
        const proc = spawn(chrome, [
            '--remote-debugging-port=9222',
            `--user-data-dir=${path.join(ROOT_DIR, 'browser-profile')}`,
            '--no-first-run',
            '--no-default-browser-check',
            'https://sidia.bpjsketenagakerjaan.go.id/login'
        ], { detached: true, stdio: 'ignore' });
        proc.unref();
        pool.pushLog('🌐 Membuka Google Chrome resmi di Port 9222 (Mimic Auth)...', null, 'SYS');
        return true;
    } catch (e) {
        pool.pushLog(`❌ Gagal membuka Google Chrome: ${e.message}`, null, 'SYS');
        return false;
    }
}

function buildStats() {
    const events = readEvents();
    const byDay = {}, byType = {}, runs = [];
    let totalDocs = 0;

    for (const e of events) {
        const day = (e.time || '').slice(0, 10);
        if (e.type === 'doc_processed') {
            totalDocs++;
            if (day) byDay[day] = (byDay[day] || 0) + 1;
            byType[e.docType || 'Lainnya'] = (byType[e.docType || 'Lainnya'] || 0) + 1;
        } else if (e.type === 'run_end') {
            runs.push({ time: e.time, total: e.total || 0, status: e.status || 'ok', error: e.error || null });
        }
    }

    const days = [];
    for (let i = 13; i >= 0; i--) {
        const key = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        days.push({ date: key, count: byDay[key] || 0 });
    }
    const todayKey = new Date().toISOString().slice(0, 10);
    return { totalDocs, todayDocs: byDay[todayKey] || 0, totalRuns: runs.length, days, byType, recentRuns: runs.slice(-20).reverse() };
}

function getLegacySessionStatus() {
    if (!fs.existsSync(SESSION_FILE)) return { hasSession: false };
    try {
        const data = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
        const stat = fs.statSync(SESSION_FILE);
        return {
            hasSession: !!(data && (data.authToken || data.authSikd || data.cookies)),
            updatedAt: stat.mtime.toISOString(),
            hasToken: !!data.authToken,
            hasSikd: !!data.authSikd,
            hasCookies: !!data.cookies
        };
    } catch {
        return { hasSession: false };
    }
}

async function handleSystemRoutes(req, res, url, pool) {
    if (req.method === 'GET' && url === '/api/health') {
        const st = pool.getStatus();
        return sendJson(res, 200, {
            ok: true,
            version: '2.0.0',
            uptimeSec: Math.round(process.uptime()),
            sqliteVec: isVecLoaded(),
            activeWorkers: st.activeCount,
            maxConcurrent: st.maxConcurrent
        });
    }
    if (req.method === 'GET' && url === '/api/stats') return sendJson(res, 200, buildStats());
    if (req.method === 'GET' && url === '/api/status') return sendJson(res, 200, pool.getStatus());

    if (req.method === 'POST' && url === '/api/run') {
        const body = await readBody(req);
        const result = body.accountId
            ? pool.startAccount(body.accountId, !!body.headless)
            : pool.startAllEnabled(!!body.headless);
        return sendJson(res, result.ok ? 200 : 409, result);
    }
    if (req.method === 'POST' && url === '/api/stop') {
        const body = await readBody(req);
        const ok = body.accountId ? pool.stopAccount(body.accountId) : pool.stopAll();
        return sendJson(res, ok ? 200 : 409, { ok, message: ok ? 'Menghentikan worker...' : 'Tidak ada worker aktif' });
    }
    if (req.method === 'POST' && url === '/api/mimic-auth') {
        const ok = launchMimicAuth(pool);
        return sendJson(res, ok ? 200 : 500, {
            ok,
            message: ok ? 'Jendela Google Chrome asli (Port 9222) dibuka.' : 'Gagal membuka Google Chrome.'
        });
    }
    if (req.method === 'GET' && url === '/api/session') return sendJson(res, 200, getLegacySessionStatus());
    if (req.method === 'POST' && url === '/api/session') {
        const body = await readBody(req);
        if (body && body._error) return sendJson(res, 413, { ok: false, message: body._error });
        try {
            const cleaned = cleanSessionPayload(body.session || body);
            fs.mkdirSync(path.dirname(SESSION_FILE), { recursive: true });
            fs.writeFileSync(SESSION_FILE, JSON.stringify(cleaned, null, 2), 'utf8');
            if (getAccount('acc_default', false)) saveAccountSession('acc_default', cleaned);
            return sendJson(res, 200, { ok: true, message: 'Sesi tersimpan', status: getLegacySessionStatus() });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: 'Format data sesi tidak valid: ' + e.message });
        }
    }
    if (req.method === 'DELETE' && url === '/api/session') {
        if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
        return sendJson(res, 200, { ok: true, message: 'Sesi dihapus', status: getLegacySessionStatus() });
    }
    return false;
}

module.exports = { handleSystemRoutes };
