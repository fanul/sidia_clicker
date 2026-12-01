/**
 * Legacy Settings, v2 Pipeline/AI Settings & LLM Connection Test Routes
 */

const { getPublicSettings, saveSettings } = require('../../../settings');
const { getAppSettings, setAppSettings } = require('../../../db');
const { testLlmConnection, testEmbeddingConnection, fetchAvailableModels, getGeminiQuotaStatus } = require('../../../llmService');
const { sendJson, readBody } = require('../helpers');

function getPublicV2Settings() {
    const raw = getAppSettings();
    return {
        ...raw,
        hasApiKey: !!raw.llm_api_key,
        llm_api_key: raw.llm_api_key ? '••••••••' : '',
        hasEmbeddingApiKey: !!raw.embedding_api_key,
        embedding_api_key: raw.embedding_api_key ? '••••••••' : ''
    };
}

async function handleSettingsRoutes(req, res, url, pool) {
    if (req.method === 'GET' && url === '/api/settings') {
        return sendJson(res, 200, getPublicSettings());
    }
    if (req.method === 'POST' && url === '/api/settings') {
        const body = await readBody(req);
        try {
            saveSettings(body);
            return sendJson(res, 200, { ok: true, running: pool.getStatus().running, settings: getPublicSettings() });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (req.method === 'GET' && url === '/api/v2/settings') {
        return sendJson(res, 200, getPublicV2Settings());
    }
    if (req.method === 'POST' && url === '/api/v2/settings') {
        const body = await readBody(req);
        try {
            setAppSettings(body);
            return sendJson(res, 200, { ok: true, settings: getPublicV2Settings() });
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (req.method === 'POST' && url === '/api/llm/test') {
        const body = await readBody(req);
        const stored = getAppSettings();
        const merged = {
            ...stored,
            ...body,
            llm_api_key: (body.llm_api_key && body.llm_api_key !== '••••••••') ? body.llm_api_key : stored.llm_api_key
        };
        try {
            return sendJson(res, 200, await testLlmConnection(merged));
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (req.method === 'POST' && url === '/api/embedding/test') {
        const body = await readBody(req);
        const stored = getAppSettings();
        const merged = {
            ...stored,
            ...body,
            embedding_api_key: (body.embedding_api_key && body.embedding_api_key !== '••••••••')
                ? body.embedding_api_key
                : stored.embedding_api_key
        };
        try {
            return sendJson(res, 200, await testEmbeddingConnection(merged));
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (req.method === 'GET' && url.startsWith('/api/gemini/quota')) {
        const stored = getAppSettings();
        const doLivePing = url.includes('live=1') || url.includes('live=true');
        try {
            return sendJson(res, 200, await getGeminiQuotaStatus(stored, doLivePing));
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    if (req.method === 'POST' && url === '/api/models/list') {
        const body = await readBody(req);
        const stored = getAppSettings();
        const kind = body.kind === 'embedding' ? 'embedding' : 'chat';
        const storedKey = kind === 'embedding' ? stored.embedding_api_key : stored.llm_api_key;
        const apiKey = (body.apiKey && body.apiKey !== '••••••••') ? body.apiKey : storedKey;
        try {
            return sendJson(res, 200, await fetchAvailableModels({
                provider: body.provider,
                baseUrl: body.baseUrl,
                apiKey,
                kind
            }));
        } catch (e) {
            return sendJson(res, 400, { ok: false, message: e.message });
        }
    }
    return false;
}

module.exports = { handleSettingsRoutes };
