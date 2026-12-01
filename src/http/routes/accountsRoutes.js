/**
 * Multi-Account CRUD, Per-Account Run/Stop & Session Routes
 */

const {
    listAccounts,
    createAccount,
    updateAccount,
    deleteAccount,
    saveAccountSession,
    clearAccountSession
} = require('../../../db');
const { sendJson, readBody, cleanSessionPayload } = require('../helpers');

async function handleAccountsRoutes(req, res, url, pool) {
    if (req.method === 'GET' && url === '/api/accounts') {
        const st = pool.getStatus();
        const runningIds = new Set(st.activeWorkers.map(w => w.accountId));
        const queuedIds = new Set(st.queuedAccountIds);
        const accounts = listAccounts(false).map(acc => ({
            ...acc,
            liveState: runningIds.has(acc.id) ? 'RUNNING' : (queuedIds.has(acc.id) ? 'QUEUED' : acc.status)
        }));
        return sendJson(res, 200, { accounts, maxConcurrent: st.maxConcurrent, activeCount: st.activeCount });
    }

    if (req.method === 'POST' && url === '/api/accounts') {
        const body = await readBody(req);
        try {
            return sendJson(res, 201, { ok: true, account: createAccount(body) });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }

    const match = url.match(/^\/api\/accounts\/([^\/]+)(?:\/(run|stop|session))?$/);
    if (!match) return false;

    const accId = decodeURIComponent(match[1]);
    const action = match[2];

    if (!action && req.method === 'PUT') {
        const body = await readBody(req);
        try {
            return sendJson(res, 200, { ok: true, account: updateAccount(accId, body) });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (!action && req.method === 'DELETE') {
        pool.stopAccount(accId);
        deleteAccount(accId);
        return sendJson(res, 200, { ok: true });
    }
    if (action === 'run' && req.method === 'POST') {
        const body = await readBody(req);
        const result = pool.startAccount(accId, !!body.headless);
        return sendJson(res, result.ok ? 200 : 409, result);
    }
    if (action === 'stop' && req.method === 'POST') {
        const ok = pool.stopAccount(accId);
        return sendJson(res, 200, { ok, message: ok ? 'Worker dihentikan' : 'Worker tidak berjalan' });
    }
    if (action === 'session' && req.method === 'POST') {
        const body = await readBody(req);
        if (body && body._error) return sendJson(res, 413, { ok: false, message: body._error });
        try {
            const cleaned = cleanSessionPayload(body.session || body);
            const updated = saveAccountSession(accId, cleaned);
            pool.pushLog(`💉 Sesi akun ${updated.username} berhasil disuntikkan!`, null, 'SESI');
            return sendJson(res, 200, { ok: true, message: `Sesi akun ${updated.username} tersimpan`, account: updated });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: 'Format sesi tidak valid: ' + e.message });
        }
    }
    if (action === 'session' && req.method === 'DELETE') {
        clearAccountSession(accId);
        return sendJson(res, 200, { ok: true, message: 'Sesi akun dihapus' });
    }

    return false;
}

module.exports = { handleAccountsRoutes };
