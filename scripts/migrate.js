/**
 * SIDIA SQLite + SQLite-Vec Migration & Schema Integrity Runner
 * Memeriksa, membuat tabel v2 (multi-account, telemetry, vector chunks, sqlite-vec),
 * dan mengimpor akun default dari .env / data/session.json jika tabel accounts kosong.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const sqliteVec = require('sqlite-vec');

const ROOT_DIR = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'sidia.db');

function runMigrations() {
    console.log('[MIGRATE] Memeriksa integritas direktori data dan database SQLite + sqlite-vec...');
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.mkdirSync(path.join(DATA_DIR, 'pdfs'), { recursive: true });
    fs.mkdirSync(path.join(DATA_DIR, 'sessions'), { recursive: true });

    const db = new DatabaseSync(DB_PATH, { allowExtension: true });

    try {
        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA synchronous = NORMAL;
        `);
    } catch (e) {
        console.warn(`[MIGRATE] Peringatan pragma WAL: ${e.message}`);
    }

    let vecLoaded = false;
    try {
        sqliteVec.load(db);
        const v = db.prepare('SELECT vec_version() as v').get();
        console.log(`[MIGRATE] Ekstensi sqlite-vec aktif: ${v.v}`);
        vecLoaded = true;
    } catch (e) {
        console.warn(`[MIGRATE] Peringatan sqlite-vec: ${e.message}`);
    }

    db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TEXT DEFAULT (datetime('now'))
        );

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
        CREATE INDEX IF NOT EXISTS idx_accounts_enabled ON accounts(enabled);
        CREATE INDEX IF NOT EXISTS idx_accounts_username ON accounts(username);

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
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
        CREATE INDEX IF NOT EXISTS idx_documents_menu ON documents(menu);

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
        CREATE INDEX IF NOT EXISTS idx_elements_doc ON doc_elements(doc_id);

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
        CREATE INDEX IF NOT EXISTS idx_chunks_doc ON document_chunks(doc_id);
        CREATE INDEX IF NOT EXISTS idx_chunks_account ON document_chunks(account_id);
    `);

    // Ensure all v2 columns exist on pre-existing documents table
    const tableInfo = db.prepare(`PRAGMA table_info(documents)`).all();
    const existingCols = new Set(tableInfo.map(c => c.name));
    const requiredCols = [
        { name: 'account_id', type: 'TEXT' },
        { name: 'menu', type: 'TEXT' },
        { name: 'nomor_naskah', type: 'TEXT' },
        { name: 'perihal', type: 'TEXT' },
        { name: 'pengirim', type: 'TEXT' },
        { name: 'tanggal', type: 'TEXT' },
        { name: 'has_font_weight_black', type: 'INTEGER DEFAULT 1' },
        { name: 'status', type: "TEXT DEFAULT 'PENDING'" },
        { name: 'row_index', type: 'INTEGER' },
        { name: 'url', type: 'TEXT' },
        { name: 'buttons_json', type: 'TEXT' },
        { name: 'error_reason', type: 'TEXT' },
        { name: 'disposisi_json', type: 'TEXT' },
        { name: 'detail_disposisi_json', type: 'TEXT' },
        { name: 'feedback_others_json', type: 'TEXT' },
        { name: 'disposisi_others_json', type: 'TEXT' },
        { name: 'pdf_path', type: 'TEXT' },
        { name: 'pdf_sha256', type: 'TEXT' },
        { name: 'pdf_pages', type: 'INTEGER' },
        { name: 'pdf_extractor', type: 'TEXT' },
        { name: 'pdf_text', type: 'TEXT' },
        { name: 'llm_reply', type: 'TEXT' },
        { name: 'llm_model', type: 'TEXT' },
        { name: 'telemetry_json', type: 'TEXT' },
        { name: 'created_at', type: "TEXT DEFAULT (datetime('now'))" },
        { name: 'updated_at', type: "TEXT DEFAULT (datetime('now'))" }
    ];

    for (const col of requiredCols) {
        if (!existingCols.has(col.name)) {
            console.log(`[MIGRATE] Menambahkan kolom baru ke tabel documents: ${col.name}...`);
            db.exec(`ALTER TABLE documents ADD COLUMN ${col.name} ${col.type};`);
        }
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_documents_account ON documents(account_id);`);

    // Ensure sqlite-vec virtual table for vector embeddings (768 default dim, recreated dynamically if dim changes)
    if (vecLoaded) {
        try {
            db.exec(`
                CREATE VIRTUAL TABLE IF NOT EXISTS document_vectors USING vec0(
                    chunk_id INTEGER PRIMARY KEY,
                    embedding float[768] distance_metric=cosine
                );
            `);
            console.log('[MIGRATE] Tabel virtual sqlite-vec (document_vectors) siap.');
        } catch (e) {
            console.warn(`[MIGRATE] Info document_vectors: ${e.message}`);
        }
    }

    // Seed default account from .env + data/session.json if accounts table is empty
    const accCount = db.prepare('SELECT COUNT(*) as c FROM accounts').get().c;
    if (accCount === 0) {
        try {
            const { readValues } = require('../settings');
            const envVals = readValues();
            const username = envVals.SIDIA_USERNAME;
            if (username && username !== 'your_username_here') {
                let sessionJson = null;
                const legacySession = path.join(DATA_DIR, 'session.json');
                if (fs.existsSync(legacySession)) {
                    sessionJson = fs.readFileSync(legacySession, 'utf8');
                    fs.writeFileSync(path.join(DATA_DIR, 'sessions', 'acc_default.json'), sessionJson, 'utf8');
                }
                db.prepare(`
                    INSERT INTO accounts (id, label, username, password, document_types, skip_submenus, feedback_message, enabled, session_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                `).run(
                    'acc_default',
                    `Akun Utama (${username})`,
                    username,
                    envVals.SIDIA_PASSWORD || '',
                    envVals.DOCUMENT_TYPES || 'NKH0002,NKH0001,NKH0016,NKH0017',
                    envVals.SKIP_SUBMENUS || '',
                    envVals.FEEDBACK_MESSAGE || 'dipedomani dan dilaksanakan',
                    sessionJson
                );
                console.log(`[MIGRATE] Akun default '${username}' otomatis diimpor dari .env.`);
            }
        } catch (e) {
            console.warn(`[MIGRATE] Skip seed akun default: ${e.message}`);
        }
    }

    db.close();
    console.log('[MIGRATE] Database & skema SQLite + sqlite-vec siap digunakan (100% up to date).');
}

if (require.main === module) {
    try {
        runMigrations();
        process.exit(0);
    } catch (err) {
        console.error('[MIGRATE] Gagal menjalankan migrasi:', err);
        process.exit(1);
    }
}

module.exports = { runMigrations };
