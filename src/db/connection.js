/**
 * SQLite + sqlite-vec Singleton Connection & Schema Bootstrap
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const sqliteVec = require('sqlite-vec');
const { createLogger } = require('../utils/logger');

const log = createLogger('DB');
const ROOT_DIR = path.join(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'sidia.db');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

let dbInstance = null;
let vecLoaded = false;

function isVecLoaded() {
    return vecLoaded;
}

function safeJsonParse(str, fallback = null) {
    if (!str) return fallback;
    try {
        return JSON.parse(str);
    } catch {
        return fallback;
    }
}

function ensureSchema(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
            id TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            username TEXT NOT NULL,
            password TEXT NOT NULL DEFAULT '',
            pdf_password TEXT,
            document_types TEXT,
            skip_submenus TEXT,
            feedback_message TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            session_json TEXT,
            status TEXT NOT NULL DEFAULT 'IDLE',
            last_run_at TEXT,
            last_error TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            account_id TEXT,
            menu TEXT,
            nomor_naskah TEXT,
            perihal TEXT,
            pengirim TEXT,
            tanggal TEXT,
            has_font_weight_black INTEGER DEFAULT 1,
            status TEXT DEFAULT 'PENDING',
            row_index INTEGER,
            url TEXT,
            buttons_json TEXT,
            error_reason TEXT,
            disposisi_json TEXT,
            detail_disposisi_json TEXT,
            feedback_others_json TEXT,
            disposisi_others_json TEXT,
            pdf_path TEXT,
            pdf_sha256 TEXT,
            pdf_pages INTEGER,
            pdf_extractor TEXT,
            pdf_text TEXT,
            llm_reply TEXT,
            llm_model TEXT,
            telemetry_json TEXT,
            graph_json TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS doc_elements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT,
            tag TEXT,
            text TEXT,
            classes TEXT,
            selector TEXT,
            is_visible INTEGER,
            attributes_json TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS document_chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            account_id TEXT,
            chunk_index INTEGER NOT NULL DEFAULT 0,
            source_type TEXT NOT NULL DEFAULT 'pdf',
            content TEXT NOT NULL,
            metadata_json TEXT,
            embedding_json TEXT,
            embedding_model TEXT,
            embedding_dim INTEGER,
            created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
        CREATE INDEX IF NOT EXISTS idx_documents_menu ON documents(menu);
        CREATE INDEX IF NOT EXISTS idx_elements_doc ON doc_elements(doc_id);
        CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(doc_id);

        CREATE TABLE IF NOT EXISTS case_threads (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            summary TEXT,
            status TEXT NOT NULL DEFAULT 'OPEN',
            priority TEXT NOT NULL DEFAULT 'MEDIUM',
            pic TEXT,
            due_date TEXT,
            action_notes TEXT,
            ai_conclusion TEXT,
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_threads_status ON case_threads(status);

        CREATE TABLE IF NOT EXISTS thread_documents (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            thread_id TEXT NOT NULL,
            doc_id TEXT NOT NULL,
            relation_type TEXT NOT NULL DEFAULT 'related',
            similarity_score REAL,
            added_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_td_thread ON thread_documents(thread_id);
        CREATE INDEX IF NOT EXISTS idx_td_doc ON thread_documents(doc_id);

        CREATE TABLE IF NOT EXISTS chat_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL DEFAULT 'default',
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            citations_json TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_chat_session ON chat_messages(session_id);
    `);

    // Backfill v2 columns on legacy documents table
    const cols = new Set(db.prepare('PRAGMA table_info(documents)').all().map(c => c.name));
    const v2Cols = [
        ['account_id', 'TEXT'], ['disposisi_json', 'TEXT'], ['detail_disposisi_json', 'TEXT'],
        ['feedback_others_json', 'TEXT'], ['disposisi_others_json', 'TEXT'], ['pdf_path', 'TEXT'],
        ['pdf_sha256', 'TEXT'], ['pdf_pages', 'INTEGER'], ['pdf_extractor', 'TEXT'],
        ['pdf_text', 'TEXT'], ['llm_reply', 'TEXT'], ['llm_model', 'TEXT'], ['telemetry_json', 'TEXT']
    ];
    for (const [name, type] of v2Cols) {
        if (!cols.has(name)) db.exec(`ALTER TABLE documents ADD COLUMN ${name} ${type};`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_documents_account ON documents(account_id);');

    // Idempotent column upgrades for existing databases
    try {
        const cols = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
        if (!cols.includes('graph_json')) {
            db.exec('ALTER TABLE documents ADD COLUMN graph_json TEXT');
        }
    } catch {}

    if (vecLoaded) {
        try {
            db.exec(`
                CREATE VIRTUAL TABLE IF NOT EXISTS document_vectors USING vec0(
                    chunk_id INTEGER PRIMARY KEY,
                    embedding float[768] distance_metric=cosine
                );
            `);
        } catch {}
    }
}

function getDb() {
    if (dbInstance) return dbInstance;
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.mkdirSync(SESSIONS_DIR, { recursive: true });

        dbInstance = new DatabaseSync(DB_PATH, { allowExtension: true });
        try {
            dbInstance.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
        } catch (e) {
            log.warn('WAL pragma warning', { error: e.message });
        }

        try {
            sqliteVec.load(dbInstance);
            vecLoaded = true;
        } catch (e) {
            vecLoaded = false;
            log.warn('sqlite-vec unavailable', { error: e.message });
        }

        ensureSchema(dbInstance);
        return dbInstance;
    } catch (err) {
        log.error('Failed to initialize SQLite', { error: err.message });
        return null;
    }
}

module.exports = {
    DATA_DIR,
    DB_PATH,
    SESSIONS_DIR,
    getDb,
    isVecLoaded,
    safeJsonParse
};
