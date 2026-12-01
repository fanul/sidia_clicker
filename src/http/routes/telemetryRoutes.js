/**
 * Real-Telemetry Feed, Document Inspector & Vector Search Routes
 */

const {
    getAppSettings,
    getRecentTelemetryFeed,
    getDocumentDetail,
    deleteDocuments,
    searchDocumentVectors
} = require('../../../db');
const { createEmbedding } = require('../../../llmService');
const { sendJson, readBody } = require('../helpers');

async function handleTelemetryRoutes(req, res, url, pool) {
    if (req.method === 'GET' && url === '/api/telemetry/feed') {
        return sendJson(res, 200, {
            ...getRecentTelemetryFeed(25),
            pool: pool.getStatus()
        });
    }

    if (req.method === 'POST' && url === '/api/documents/bulk-delete') {
        const body = await readBody(req);
        const ids = Array.isArray(body.ids) ? body.ids : [];
        if (ids.length === 0) return sendJson(res, 400, { ok: false, message: 'Pilih minimal 1 dokumen untuk dihapus' });
        const result = deleteDocuments(ids);
        return sendJson(res, 200, { ok: true, ...result });
    }

    const docMatch = url.match(/^\/api\/documents\/([^\/]+)$/);
    if (docMatch && req.method === 'GET') {
        const detail = getDocumentDetail(decodeURIComponent(docMatch[1]));
        if (!detail) return sendJson(res, 404, { ok: false, message: 'Dokumen tidak ditemukan' });
        return sendJson(res, 200, { ok: true, document: detail });
    }
    if (docMatch && req.method === 'DELETE') {
        const result = deleteDocuments([decodeURIComponent(docMatch[1])]);
        return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url === '/api/vector/search') {
        const body = await readBody(req);
        const query = String(body.query || '').trim();
        if (!query) return sendJson(res, 400, { ok: false, message: 'Query pencarian wajib diisi' });

        const settings = getAppSettings();
        let queryEmbedding = null;
        try { queryEmbedding = await createEmbedding(query, settings); } catch {}
        const results = searchDocumentVectors(queryEmbedding, body.limit || 10, body.accountId || null, query);
        return sendJson(res, 200, {
            ok: true,
            mode: queryEmbedding ? 'vector_cosine' : 'keyword_fallback',
            results
        });
    }

    return false;
}

module.exports = { handleTelemetryRoutes };
