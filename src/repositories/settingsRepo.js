/**
 * Application Settings Repository (with AES-256-GCM encryption for API keys)
 */

const { getDb } = require('../db/connection');
const { encryptSecret, decryptSecret } = require('../security/cryptoService');

const SECRET_KEYS = new Set(['llm_api_key', 'embedding_api_key']);

const DEFAULT_APP_SETTINGS = {
    max_concurrent_accounts: '2',
    enable_telemetry_crawl: 'true',
    enable_pdf_download: 'true',
    enable_llm_feedback: 'false',
    // Generic LLM (Chat, Auto-Feedback, RAG Q&A, Thread Analysis)
    llm_provider: 'openai_compatible',
    llm_base_url: 'http://localhost:11434/v1',
    llm_api_key: '',
    llm_model: 'llama3.2',
    llm_system_prompt: 'Anda adalah asisten administrasi BPJS Ketenagakerjaan. Buatlah balasan feedback disposisi naskah dinas yang singkat, sopan, formal, dan kontekstual dalam bahasa Indonesia (maksimal 2 kalimat) berdasarkan isi surat, instruksi disposisi, dan feedback staff sebelumnya.',
    // Dedicated Embedding Model (Vector DB sqlite-vec & Memo Correlation)
    embedding_provider: 'openai_compatible',
    embedding_base_url: 'http://localhost:11434/v1',
    embedding_api_key: '',
    embedding_model: 'nomic-embed-text',
    pdf_extractor_engine: 'auto'
};

function getAppSettings() {
    const db = getDb();
    const merged = { ...DEFAULT_APP_SETTINGS };
    if (!db) return merged;
    try {
        const rows = db.prepare('SELECT key, value FROM app_settings').all();
        for (const row of rows) {
            if (row.value !== null && row.value !== undefined) {
                merged[row.key] = SECRET_KEYS.has(row.key) ? decryptSecret(row.value) : row.value;
            }
        }
    } catch {}
    return merged;
}

function setAppSettings(updates = {}) {
    const db = getDb();
    if (!db) return getAppSettings();
    const stmt = db.prepare(`
        INSERT INTO app_settings (key, value, updated_at)
        VALUES (?, ?, datetime('now'))
        ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = datetime('now')
    `);
    for (const [k, v] of Object.entries(updates)) {
        if (v === undefined) continue;
        if (SECRET_KEYS.has(k) && (v === '' || v === '••••••••')) continue;
        const valToStore = SECRET_KEYS.has(k) ? encryptSecret(String(v)) : String(v);
        stmt.run(k, valToStore);
    }
    return getAppSettings();
}

module.exports = {
    DEFAULT_APP_SETTINGS,
    getAppSettings,
    setAppSettings
};
