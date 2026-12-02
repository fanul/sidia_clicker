/**
 * Project Management / Case Threads, Auto-Correlation & Floating RAG Chatbot Routes
 */

const {
    listThreads,
    createThread,
    updateThread,
    deleteThread,
    linkDocumentToThread,
    unlinkDocumentFromThread,
    getChatHistory,
    clearChatHistory
} = require('../../../db');
const { autoCorrelateAllDocuments } = require('../../services/threadCorrelatorService');
const { askKnowledgeBase, analyzeThreadResolution } = require('../../services/ragChatService');
const { getSavedPersonalSchedule, generatePersonalSchedule, toggleScheduleItemDone, getUsersWorkloadSummary } = require('../../services/workPlannerService');
const { sendJson, readBody } = require('../helpers');

async function handleThreadsRoutes(req, res, url) {
    // ---- Project Management / Case Threads ----
    if (req.method === 'GET' && url === '/api/threads') {
        const threads = listThreads();
        const counts = { OPEN: 0, IN_PROGRESS: 0, WAITING_REPLY: 0, DONE: 0 };
        for (const t of threads) {
            if (counts[t.status] !== undefined) counts[t.status]++;
        }
        return sendJson(res, 200, { ok: true, counts, threads });
    }

    if (req.method === 'POST' && url === '/api/threads') {
        const body = await readBody(req);
        try {
            return sendJson(res, 201, { ok: true, thread: createThread(body) });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }

    if (req.method === 'POST' && url === '/api/threads/auto-link') {
        try {
            const stats = autoCorrelateAllDocuments();
            return sendJson(res, 200, { ok: true, ...stats });
        } catch (e) {
            return sendJson(res, 500, { ok: false, message: e.message });
        }
    }

    // ---- Personal & Multi-User AI Work Planner + Daily 8h Workload Status ----
    if (req.method === 'GET' && url === '/api/threads/users-workload') {
        const qDate = new URL(req.url, 'http://localhost').searchParams.get('date') || null;
        return sendJson(res, 200, { ok: true, date: qDate || 'ALL', users: getUsersWorkloadSummary(qDate) });
    }
    if (req.method === 'GET' && url === '/api/threads/ai-schedule') {
        const qDate = new URL(req.url, 'http://localhost').searchParams.get('date') || null;
        return sendJson(res, 200, { ok: true, date: qDate || 'ALL', schedule: getSavedPersonalSchedule(), users: getUsersWorkloadSummary(qDate) });
    }
    if (req.method === 'POST' && url === '/api/threads/ai-schedule') {
        const body = await readBody(req);
        try {
            const schedule = await generatePersonalSchedule(body.userLabel || 'Mohammad Afwanul Hakim');
            return sendJson(res, 200, { ok: true, schedule, users: getUsersWorkloadSummary(body.date || null) });
        } catch (e) {
            return sendJson(res, 500, { ok: false, message: e.message });
        }
    }
    const schedItemMatch = url.match(/^\/api\/threads\/ai-schedule\/([^\/?]+)/);
    if (schedItemMatch && req.method === 'PATCH') {
        const body = await readBody(req);
        const updated = toggleScheduleItemDone(decodeURIComponent(schedItemMatch[1]), !!body.done);
        return sendJson(res, updated ? 200 : 404, updated ? { ok: true, schedule: updated, users: getUsersWorkloadSummary(body.date || null) } : { ok: false, message: 'Item tidak ditemukan' });
    }

    const thrMatch = url.match(/^\/api\/threads\/([^\/]+)(?:\/(link|unlink|analyze))?$/);
    if (thrMatch) {
        const thrId = decodeURIComponent(thrMatch[1]);
        const action = thrMatch[2];

        if (!action && req.method === 'PUT') {
            const body = await readBody(req);
            try {
                return sendJson(res, 200, { ok: true, thread: updateThread(thrId, body) });
            } catch (e) {
                return sendJson(res, 400, { ok: false, message: e.message });
            }
        }
        if (!action && req.method === 'DELETE') {
            deleteThread(thrId);
            return sendJson(res, 200, { ok: true });
        }
        if (action === 'link' && req.method === 'POST') {
            const body = await readBody(req);
            if (!body.doc_id) return sendJson(res, 400, { ok: false, message: 'doc_id wajib diisi' });
            linkDocumentToThread(thrId, body.doc_id, body.relation_type || 'manual', null);
            return sendJson(res, 200, { ok: true });
        }
        if (action === 'unlink' && req.method === 'POST') {
            const body = await readBody(req);
            unlinkDocumentFromThread(thrId, body.doc_id);
            return sendJson(res, 200, { ok: true });
        }
        if (action === 'analyze' && req.method === 'POST') {
            try {
                return sendJson(res, 200, await analyzeThreadResolution(thrId));
            } catch (e) {
                return sendJson(res, 400, { ok: false, message: e.message });
            }
        }
    }

    // ---- Floating RAG Chatbot ----
    if (req.method === 'GET' && url === '/api/rag/history') {
        return sendJson(res, 200, { ok: true, messages: getChatHistory('default', 40) });
    }
    if (req.method === 'DELETE' && url === '/api/rag/history') {
        clearChatHistory('default');
        return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url === '/api/rag/ask') {
        const body = await readBody(req);
        try {
            return sendJson(res, 200, await askKnowledgeBase(body.question, body.sessionId || 'default'));
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }

    return false;
}

module.exports = { handleThreadsRoutes };
