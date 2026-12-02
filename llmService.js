/**
 * SIDIA LLM & Embedding Service
 * Supports:
 *  - OpenAI-Compatible APIs (OpenAI, Ollama, OpenRouter, LiteLLM, vLLM)
 *  - Google Gemini API (Generative Language REST API)
 */

const chalk = require('chalk');
const { emitTelemetry } = require('./telemetryScraper');

const modelCapabilitiesCache = new Map();

function normalizeBaseUrl(url) {
    return String(url || 'http://localhost:11434/v1').replace(/\/+$/, '');
}

/**
 * Dynamically discover & cache model output token capability from provider /models API.
 * Returns exact provider-reported maxOutput (e.g. 384000 for KelontongAI, 65536 for Gemini)
 * or null (meaning omit max_tokens so the provider uses the model's full native limit).
 */
async function resolveModelMaxTokens(model = '', provider = 'openai_compatible', settings = {}, override = null) {
    if (override && Number.isFinite(Number(override)) && Number(override) > 0) {
        return Number(override);
    }
    const cfgMax = settings && settings.llm_max_tokens ? parseInt(settings.llm_max_tokens, 10) : 0;
    if (Number.isFinite(cfgMax) && cfgMax > 0) return cfgMax;

    const cacheKey = `${provider}|${normalizeBaseUrl(settings.llm_base_url)}|${model}`;
    if (modelCapabilitiesCache.has(cacheKey)) {
        return modelCapabilitiesCache.get(cacheKey).maxOutput || null;
    }

    try {
        const res = await fetchAvailableModels({
            provider,
            baseUrl: settings.llm_base_url,
            apiKey: settings.llm_api_key,
            kind: 'chat'
        });
        if (res && Array.isArray(res.models)) {
            for (const m of res.models) {
                const k = `${provider}|${normalizeBaseUrl(settings.llm_base_url)}|${m.id}`;
                modelCapabilitiesCache.set(k, {
                    maxOutput: m.maxOutput || m.outputTokenLimit || null,
                    contextWindow: m.contextWindow || null
                });
            }
        }
        const hit = modelCapabilitiesCache.get(cacheKey);
        return (hit && hit.maxOutput) ? hit.maxOutput : null;
    } catch {
        return null; // Omit max_tokens -> provider uses full native limit
    }
}

const geminiQuotaState = {
    requests: [], // { ts, model, kind, estTokens, status }
    lastStatus: null,
    lastError: null,
    lastModel: null,
    lastCheckedAt: null
};

function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadPersistedGeminiUsage() {
    try {
        const { getDb } = require('./src/db/connection');
        const db = getDb();
        if (!db) return { rpd: 0, tokensToday: 0, errorsToday: 0 };
        const rows = db.prepare("SELECT key, value FROM app_settings WHERE key IN ('gemini_usage_date','gemini_rpd','gemini_tokens_today','gemini_errors_today')").all();
        const map = {};
        for (const r of rows) map[r.key] = r.value;
        if (map.gemini_usage_date !== getTodayKey()) return { rpd: 0, tokensToday: 0, errorsToday: 0 };
        return {
            rpd: parseInt(map.gemini_rpd || '0', 10) || 0,
            tokensToday: parseInt(map.gemini_tokens_today || '0', 10) || 0,
            errorsToday: parseInt(map.gemini_errors_today || '0', 10) || 0
        };
    } catch {
        return { rpd: 0, tokensToday: 0, errorsToday: 0 };
    }
}

function savePersistedGeminiUsage(deltaReq, deltaTok, deltaErr) {
    try {
        const { getDb } = require('./src/db/connection');
        const db = getDb();
        if (!db) return;
        const cur = loadPersistedGeminiUsage();
        const upsert = db.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')");
        upsert.run('gemini_usage_date', getTodayKey());
        upsert.run('gemini_rpd', String(cur.rpd + deltaReq));
        upsert.run('gemini_tokens_today', String(cur.tokensToday + deltaTok));
        upsert.run('gemini_errors_today', String(cur.errorsToday + deltaErr));
    } catch {}
}

function recordGeminiUsage(model, kind, estTokens, status, errMsg = null) {
    const now = Date.now();
    const tok = Math.max(1, Math.round(estTokens || 1));
    geminiQuotaState.requests.push({ ts: now, model, kind, estTokens: tok, status });
    const cutoff = now - 86400 * 1000;
    if (geminiQuotaState.requests.length > 5000) {
        geminiQuotaState.requests = geminiQuotaState.requests.filter(r => r.ts >= cutoff);
    }
    geminiQuotaState.lastStatus = status;
    geminiQuotaState.lastError = errMsg || null;
    geminiQuotaState.lastModel = model;
    geminiQuotaState.lastCheckedAt = new Date(now).toISOString();
    savePersistedGeminiUsage(1, tok, status >= 400 ? 1 : 0);
}

async function createEmbedding(text, settings = {}) {
    const clean = String(text || '').trim();
    if (!clean) return null;

    const provider = settings.embedding_provider || settings.llm_provider || 'openai_compatible';
    const apiKey = settings.embedding_api_key || (provider === settings.llm_provider ? (settings.llm_api_key || '') : '');
    const model = settings.embedding_model || (provider === 'gemini' ? 'text-embedding-004' : 'nomic-embed-text');
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            if (provider === 'gemini') {
                if (!apiKey) return null;
                const sliceText = clean.slice(0, 4500);
                const estTokens = Math.ceil(sliceText.length / 4);
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent?key=${encodeURIComponent(apiKey)}`;
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        content: { parts: [{ text: sliceText }] }
                    })
                });
                if (res.ok) {
                    recordGeminiUsage(model, 'embedding', estTokens, res.status, null);
                    const data = await res.json();
                    return (data && data.embedding && Array.isArray(data.embedding.values)) ? data.embedding.values : null;
                }
                let errTxt = `HTTP ${res.status}`;
                try {
                    const ed = await res.json();
                    if (ed && ed.error && ed.error.message) errTxt = ed.error.message;
                } catch {}
                recordGeminiUsage(model, 'embedding', estTokens, res.status, errTxt);
                if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
                    await new Promise(r => setTimeout(r, 800 * attempt));
                    continue;
                }
                return null;
            }

            // OpenAI-compatible /embeddings
            const baseUrl = normalizeBaseUrl(settings.embedding_base_url || settings.llm_base_url);
            const headers = { 'Content-Type': 'application/json' };
            if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

            const res = await fetch(`${baseUrl}/embeddings`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    model,
                    input: clean.slice(0, 4500)
                })
            });
            if (res.ok) {
                const data = await res.json();
                return (data && data.data && data.data[0] && Array.isArray(data.data[0].embedding))
                    ? data.data[0].embedding
                    : null;
            }
            if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
                await new Promise(r => setTimeout(r, 800 * attempt));
                continue;
            }
            return null;
        } catch {
            if (attempt < maxAttempts) {
                await new Promise(r => setTimeout(r, 800 * attempt));
                continue;
            }
            return null;
        }
    }
    return null;
}

async function embedChunks(chunks = [], settings = {}) {
    const model = settings.embedding_model || 'nomic-embed-text';
    const out = [];
    for (const ch of chunks) {
        const embedding = await createEmbedding(ch.content, settings);
        out.push({
            ...ch,
            embedding,
            embedding_model: embedding ? model : null
        });
    }
    return out;
}

async function callChatCompletion(systemPrompt, userPrompt, settings = {}, options = {}) {
    const provider = settings.llm_provider || 'openai_compatible';
    const apiKey = settings.llm_api_key || '';
    const model = settings.llm_model || (provider === 'gemini' ? 'gemini-2.5-flash' : 'llama3.2');
    const maxTokens = await resolveModelMaxTokens(model, provider, settings, options.maxTokens || null);

    if (provider === 'gemini') {
        if (!apiKey) throw new Error('Gemini API key belum diisi');
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const generationConfig = { temperature: 0.3 };
        if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
                generationConfig
            })
        });
        const data = await res.json();
        if (!res.ok) {
            throw new Error((data && data.error && data.error.message) || `Gemini HTTP ${res.status}`);
        }
        const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join(' ').trim();
        if (!text) throw new Error('Respons Gemini kosong');
        return { text, model };
    }

    // OpenAI-compatible /chat/completions
    const baseUrl = normalizeBaseUrl(settings.llm_base_url);
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const body = {
        model,
        temperature: 0.3,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
        ]
    };
    if (maxTokens) body.max_tokens = maxTokens;

    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error((data && data.error && data.error.message) || `LLM HTTP ${res.status}`);
    }
    const text = data?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Respons LLM kosong');
    return { text, model };
}

/**
 * Multi-turn Tool-Calling completion supporting both OpenAI-compatible & Google Gemini APIs
 */
async function callChatWithTools({ messages, tools = [], settings = {}, maxTokens = null }) {
    const provider = settings.llm_provider || 'openai_compatible';
    const apiKey = settings.llm_api_key || '';
    const model = settings.llm_model || (provider === 'gemini' ? 'gemini-2.5-flash' : 'llama3.2');
    const effectiveMaxTokens = await resolveModelMaxTokens(model, provider, settings, maxTokens);

    if (provider === 'gemini') {
        if (!apiKey) throw new Error('Gemini API key belum diisi');
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const sysMsg = messages.find(m => m.role === 'system');
        const contents = [];
        for (const m of messages) {
            if (m.role === 'system') continue;
            if (m.role === 'user') {
                contents.push({ role: 'user', parts: [{ text: m.content }] });
            } else if (m.role === 'assistant') {
                const parts = [];
                if (m.content) parts.push({ text: m.content });
                if (Array.isArray(m.tool_calls)) {
                    for (const tc of m.tool_calls) {
                        parts.push({ functionCall: { name: tc.name, args: tc.args || {} } });
                    }
                }
                contents.push({ role: 'model', parts });
            } else if (m.role === 'tool') {
                contents.push({
                    role: 'user',
                    parts: [{ functionResponse: { name: m.name, response: { result: m.result } } }]
                });
            }
        }

        const generationConfig = { temperature: 0.25 };
        if (effectiveMaxTokens) generationConfig.maxOutputTokens = effectiveMaxTokens;
        const payload = { contents, generationConfig };
        if (sysMsg) payload.systemInstruction = { parts: [{ text: sysMsg.content }] };
        if (tools.length > 0) {
            payload.tools = [{
                functionDeclarations: tools.map(t => ({
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters
                }))
            }];
        }

        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error((data && data.error && data.error.message) || `Gemini HTTP ${res.status}`);
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.filter(p => p.text).map(p => p.text).join('\n').trim();
        const toolCalls = parts.filter(p => p.functionCall).map((p, idx) => ({
            id: `call_gem_${Date.now()}_${idx}`,
            name: p.functionCall.name,
            args: p.functionCall.args || {}
        }));
        return { text, toolCalls, model };
    }

    // OpenAI-compatible /chat/completions with native function calling
    const baseUrl = normalizeBaseUrl(settings.llm_base_url);
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const oaiMessages = messages.map(m => {
        if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
            return {
                role: 'assistant',
                content: m.content || null,
                tool_calls: m.tool_calls.map(tc => ({
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) }
                }))
            };
        }
        if (m.role === 'tool') {
            return {
                role: 'tool',
                tool_call_id: m.tool_call_id,
                name: m.name,
                content: typeof m.result === 'string' ? m.result : JSON.stringify(m.result)
            };
        }
        return { role: m.role, content: m.content };
    });

    const body = {
        model,
        temperature: 0.25,
        messages: oaiMessages
    };
    if (effectiveMaxTokens) body.max_tokens = effectiveMaxTokens;
    if (tools.length > 0) {
        body.tools = tools.map(t => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters }
        }));
        body.tool_choice = 'auto';
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error((data && data.error && data.error.message) || `LLM HTTP ${res.status}`);

    const msg = data?.choices?.[0]?.message || {};
    const toolCalls = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map(tc => {
            let parsedArgs = {};
            try { parsedArgs = JSON.parse(tc.function?.arguments || '{}'); } catch {}
            return { id: tc.id, name: tc.function?.name, args: parsedArgs };
        })
        : [];
    return { text: (msg.content || '').trim(), toolCalls, model };
}

/**
 * Generate a contextual feedback reply using crawled telemetry + extracted PDF + vector context
 */
async function generateContextualFeedback({ telemetry = {}, pdfText = '', similarChunks = [], settings = {}, fallbackMessage = 'dipedomani dan dilaksanakan' }) {
    const humanizeSkill = `
Gaya Bahasa WAJIB (Humanized & Natural):
- Tulis seperti pesan staf/pejabat sungguhan di chat kantor yang sopan, ringkas, lugas, dan tidak kaku seperti robot.
- HINDARI pembuka klise berulang seperti "Terima kasih atas arahan dan disposisinya. Kami akan menindaklanjuti..." atau "sesuai ketentuan yang berlaku".
- Langsung sebutkan langkah nyata & unit/PIC yang akan dikoordinasikan dalam 1-2 kalimat pendek (contoh: "Siap Pak/Bu, segera kami koordinasikan dengan OKL terkait koreksi SLA Cabang Palu dan kami update hasilnya." atau "Baik, kami cek status alih target GEER bersama KSI untuk Alfamart dan segera laporkan progresnya.").
- Tanpa tanda kutip, tanpa bullet, maksimal 2 kalimat.`;

    const basePrompt = settings.llm_system_prompt ||
        'Anda adalah staf/pejabat BPJS Ketenagakerjaan yang membalas disposisi naskah dinas di aplikasi SIDIA secara sopan, natural, dan to the point dalam bahasa Indonesia.';
    const systemPrompt = `${basePrompt}\n${humanizeSkill}`;

    const disp = telemetry.disposisi || {};
    const otherFb = (telemetry.feedback_staff_lain || []).slice(0, 5)
        .map(f => `- ${f.nama || 'Staff'}: ${f.pesan || ''}`).join('\n');
    const detailDisp = (telemetry.detail_disposisi || []).slice(0, 5)
        .map(d => `- ${d.dari || '?'} -> ${d.kepada || '?'}: ${d.pesan || ''}`).join('\n');
    const ragCtx = (similarChunks || []).slice(0, 3)
        .map((c, i) => `[Referensi ${i + 1}] ${String(c.content || '').slice(0, 350)}`).join('\n');

    const userPrompt = [
        `Nomor Naskah: ${telemetry.nomor_naskah || '-'}`,
        `Perihal: ${telemetry.perihal || '-'}`,
        `Disposisi Dari: ${disp.dari || telemetry.pengirim || '-'}`,
        `Disposisi Kepada: ${disp.kepada || '-'}`,
        `Pesan Disposisi: ${disp.pesan || '-'}`,
        `Tanggal: ${disp.date || telemetry.tanggal || '-'}`,
        detailDisp ? `\nDetail Disposisi:\n${detailDisp}` : '',
        otherFb ? `\nFeedback Staff Lain:\n${otherFb}` : '',
        pdfText ? `\nCuplikan Isi PDF:\n${String(pdfText).slice(0, 2800)}` : '',
        ragCtx ? `\nKonteks Vector DB Terkait:\n${ragCtx}` : '',
        `\nBuat satu balasan feedback disposisi singkat (1-2 kalimat, tanpa tanda kutip) yang relevan dengan konteks di atas:`
    ].filter(Boolean).join('\n');

    try {
        console.log(chalk.cyan(`      🤖 Menghasilkan balasan feedback kontekstual via LLM (${settings.llm_provider}/${settings.llm_model})...`));
        const { text, model } = await callChatCompletion(systemPrompt, userPrompt, settings);
        const cleanedReply = text.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
        console.log(chalk.green(`      ✓ Balasan LLM (${model}): "${cleanedReply}"`));

        emitTelemetry({
            stage: 'typing',
            stageLabel: 'Sintesis Feedback LLM',
            detail: `LLM (${model}): "${cleanedReply.slice(0, 60)}"`,
            llmInfo: { model, reply: cleanedReply }
        });

        return { reply: cleanedReply, model, usedLlm: true };
    } catch (err) {
        console.log(chalk.yellow(`      ⚠ LLM gagal (${err.message}), menggunakan pesan fallback default.`));
        return { reply: fallbackMessage, model: null, usedLlm: false, error: err.message };
    }
}

async function testLlmConnection(settings = {}) {
    const start = Date.now();
    const { text, model } = await callChatCompletion(
        'Jawab singkat dalam 1 kalimat bahasa Indonesia.',
        'Balas dengan: Koneksi Generic LLM SIDIA aktif.',
        settings
    );
    return {
        ok: true,
        model,
        reply: text,
        latencyMs: Date.now() - start
    };
}

async function testEmbeddingConnection(settings = {}) {
    const start = Date.now();
    const emb = await createEmbedding('Tes koneksi embedding vector SIDIA', settings);
    if (!Array.isArray(emb) || emb.length === 0) {
        throw new Error('Gagal menghasilkan vector embedding. Periksa provider, base URL, API key, dan nama embedding model.');
    }
    return {
        ok: true,
        provider: settings.embedding_provider || 'openai_compatible',
        model: settings.embedding_model || 'nomic-embed-text',
        embeddingDim: emb.length,
        latencyMs: Date.now() - start
    };
}

async function fetchAvailableModels({ provider = 'openai_compatible', baseUrl = '', apiKey = '', kind = 'chat' } = {}) {
    if (provider === 'gemini') {
        if (!apiKey) throw new Error('Isi API Key Gemini untuk memuat daftar model');
        const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url);
        const data = await res.json();
        if (!res.ok) {
            throw new Error((data && data.error && data.error.message) || `Gemini HTTP ${res.status}`);
        }
        const rawModels = Array.isArray(data.models) ? data.models : [];
        const methodNeed = kind === 'embedding' ? 'embedContent' : 'generateContent';
        const filtered = rawModels
            .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes(methodNeed))
            .map(m => ({
                id: String(m.name || '').replace(/^models\//, ''),
                label: m.displayName || String(m.name || '').replace(/^models\//, ''),
                outputTokenLimit: m.outputTokenLimit || null
            }))
            .filter(m => m.id);

        const preferred = kind === 'embedding'
            ? ['gemini-embedding-001', 'text-embedding-004', 'embedding-001']
            : ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash', 'gemini-1.5-flash'];

        filtered.sort((a, b) => {
            const ia = preferred.indexOf(a.id);
            const ib = preferred.indexOf(b.id);
            if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
            return a.id.localeCompare(b.id);
        });
        return { ok: true, models: filtered, recommended: filtered[0]?.id || '' };
    }

    // OpenAI-compatible GET /models
    const normBase = normalizeBaseUrl(baseUrl);
    const headers = {};
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const res = await fetch(`${normBase}/models`, { headers });
    const data = await res.json();
    if (!res.ok) {
        throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
    }
    const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : []);
    let models = list.map(m => ({
        id: m.id || m.name || '',
        label: m.id || m.name || '',
        maxOutput: m.capabilities?.maxOutput || m.max_output_tokens || m.max_completion_tokens || null,
        contextWindow: m.capabilities?.contextWindow || m.context_length || null
    })).filter(m => m.id);

    if (kind === 'embedding') {
        const embedOnly = models.filter(m => /embed|bge|e5|gte|minilm/i.test(m.id));
        if (embedOnly.length > 0) models = embedOnly;
    } else {
        const chatOnly = models.filter(m => !/embed|whisper|tts|dall-e|moderation/i.test(m.id));
        if (chatOnly.length > 0) models = chatOnly;
    }

    return { ok: true, models, recommended: models[0]?.id || '' };
}

async function getGeminiQuotaStatus(settings = {}, doLivePing = false) {
    const useEmbedGemini = settings.embedding_provider === 'gemini';
    const useLlmGemini = settings.llm_provider === 'gemini';
    const apiKey = (useEmbedGemini ? settings.embedding_api_key : '')
        || (useLlmGemini ? settings.llm_api_key : '')
        || settings.embedding_api_key
        || '';
    const model = useEmbedGemini
        ? (settings.embedding_model || 'gemini-embedding-001')
        : (settings.llm_model || 'gemini-2.5-flash');

    const now = Date.now();
    const oneMinAgo = now - 60 * 1000;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const recent1m = geminiQuotaState.requests.filter(r => r.ts >= oneMinAgo);
    const persisted = loadPersistedGeminiUsage();
    const memToday = geminiQuotaState.requests.filter(r => r.ts >= todayStart.getTime());
    const tpm = recent1m.reduce((s, r) => s + (r.estTokens || 0), 0);
    const rpd = Math.max(persisted.rpd, memToday.length);
    const tokensToday = Math.max(persisted.tokensToday, memToday.reduce((s, r) => s + (r.estTokens || 0), 0));
    const errorsToday = Math.max(persisted.errorsToday, memToday.filter(r => r.status >= 400).length);

    let inputTokenLimit = null;
    let outputTokenLimit = null;
    let liveStatus = geminiQuotaState.lastStatus;
    let liveError = geminiQuotaState.lastError;
    let latencyMs = null;

    if (doLivePing && apiKey) {
        const t0 = Date.now();
        try {
            // 1. Fetch model metadata limits from Google API
            const metaRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}?key=${encodeURIComponent(apiKey)}`);
            if (metaRes.ok) {
                const meta = await metaRes.json();
                inputTokenLimit = meta.inputTokenLimit || null;
                outputTokenLimit = meta.outputTokenLimit || null;
            }
            // 2. Live quota probe via minimal embedContent (if embedding model)
            if (useEmbedGemini || /embed/i.test(model)) {
                const pingRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent?key=${encodeURIComponent(apiKey)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: { parts: [{ text: 'quota check' }] } })
                });
                latencyMs = Date.now() - t0;
                liveStatus = pingRes.status;
                if (pingRes.ok) {
                    liveError = null;
                    recordGeminiUsage(model, 'embedding', 2, pingRes.status, null);
                } else {
                    const ed = await pingRes.json().catch(() => ({}));
                    liveError = (ed && ed.error && ed.error.message) || `HTTP ${pingRes.status}`;
                    recordGeminiUsage(model, 'embedding', 2, pingRes.status, liveError);
                }
            } else {
                latencyMs = Date.now() - t0;
                liveStatus = metaRes.status;
                if (!metaRes.ok) {
                    const ed = await metaRes.json().catch(() => ({}));
                    liveError = (ed && ed.error && ed.error.message) || `HTTP ${metaRes.status}`;
                }
            }
        } catch (err) {
            liveError = err.message;
        }
    }

    const isEmbedModel = /embed/i.test(model);
    const refLimits = isEmbedModel
        ? { freeRpm: 100, freeRpd: 1000, freeTpm: 30000, paidRpm: 3000 }
        : { freeRpm: 15, freeRpd: 1500, freeTpm: 250000, paidRpm: 1000 };

    let state = 'unconfigured';
    if (apiKey) {
        if (liveStatus === 429) state = 'rate_limited';
        else if (liveStatus && liveStatus >= 400) state = 'error';
        else state = 'ok';
    }

    return {
        ok: true,
        configured: !!apiKey,
        state,
        model,
        providerActive: useEmbedGemini || useLlmGemini,
        rpm: recent1m.length,
        tpm,
        rpd,
        tokensToday,
        errorsToday,
        inputTokenLimit,
        outputTokenLimit,
        refLimits,
        lastStatus: liveStatus,
        lastError: liveError,
        latencyMs,
        lastCheckedAt: geminiQuotaState.lastCheckedAt,
        dashboardUrl: 'https://aistudio.google.com/usage'
    };
}

module.exports = {
    resolveModelMaxTokens,
    createEmbedding,
    embedChunks,
    callChatCompletion,
    callChatWithTools,
    generateContextualFeedback,
    testLlmConnection,
    testEmbeddingConnection,
    fetchAvailableModels,
    getGeminiQuotaStatus
};
