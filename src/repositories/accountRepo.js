/**
 * Multi-Account Repository (with AES-256-GCM encryption at rest for passwords)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDb, SESSIONS_DIR, safeJsonParse } = require('../db/connection');
const { encryptSecret, decryptSecret } = require('../security/cryptoService');

function maskAccount(row, includeSecrets = false) {
    if (!row) return null;
    const sessionObj = safeJsonParse(row.session_json, null);
    const hasSession = !!(sessionObj && (sessionObj.authToken || sessionObj.authSikd || sessionObj.cookies));
    const base = {
        id: row.id,
        label: row.label,
        username: row.username,
        hasPassword: !!row.password,
        hasPdfPassword: !!row.pdf_password,
        document_types: row.document_types || '',
        skip_submenus: row.skip_submenus || '',
        feedback_message: row.feedback_message || '',
        enabled: !!row.enabled,
        hasSession,
        sessionInfo: hasSession ? {
            hasToken: !!sessionObj.authToken,
            hasSikd: !!sessionObj.authSikd,
            hasCookies: !!sessionObj.cookies
        } : null,
        status: row.status || 'IDLE',
        last_run_at: row.last_run_at || null,
        last_error: row.last_error || null,
        created_at: row.created_at,
        updated_at: row.updated_at
    };
    if (includeSecrets) {
        base.password = decryptSecret(row.password);
        base.pdf_password = decryptSecret(row.pdf_password);
        base.session_json = row.session_json || null;
    }
    return base;
}

function listAccounts(includeSecrets = false) {
    const db = getDb();
    if (!db) return [];
    const rows = db.prepare('SELECT * FROM accounts ORDER BY created_at ASC').all();
    return rows.map(r => maskAccount(r, includeSecrets));
}

function getAccount(id, includeSecrets = true) {
    if (!id) return null;
    const db = getDb();
    if (!db) return null;
    const row = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
    return maskAccount(row, includeSecrets);
}

function createAccount(data = {}) {
    const db = getDb();
    if (!db) throw new Error('Database not initialized');
    const username = String(data.username || '').trim();
    if (!username) throw new Error('Username wajib diisi');

    const id = data.id || ('acc_' + crypto.randomBytes(4).toString('hex'));
    const label = String(data.label || `Akun ${username}`).trim();

    db.prepare(`
        INSERT INTO accounts (
            id, label, username, password, pdf_password,
            document_types, skip_submenus, feedback_message, enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        id,
        label,
        username,
        encryptSecret(String(data.password || '')),
        data.pdf_password ? encryptSecret(String(data.pdf_password)) : null,
        String(data.document_types || 'NKH0002,NKH0001,NKH0016,NKH0017'),
        String(data.skip_submenus || ''),
        String(data.feedback_message || 'dipedomani dan dilaksanakan'),
        data.enabled === false ? 0 : 1
    );
    return getAccount(id, false);
}

function updateAccount(id, data = {}) {
    const db = getDb();
    if (!db) throw new Error('Database not initialized');
    const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id);
    if (!existing) throw new Error('Akun tidak ditemukan');

    const label = data.label !== undefined ? String(data.label).trim() : existing.label;
    const username = data.username !== undefined ? String(data.username).trim() : existing.username;
    const password = (data.password !== undefined && data.password !== '')
        ? encryptSecret(String(data.password))
        : existing.password;
    const pdfPassword = data.pdf_password !== undefined
        ? (data.pdf_password === '' ? existing.pdf_password : (data.pdf_password === '__CLEAR__' ? null : encryptSecret(String(data.pdf_password))))
        : existing.pdf_password;
    const docTypes = data.document_types !== undefined ? String(data.document_types) : existing.document_types;
    const skipSubmenus = data.skip_submenus !== undefined ? String(data.skip_submenus) : existing.skip_submenus;
    const feedbackMsg = data.feedback_message !== undefined ? String(data.feedback_message) : existing.feedback_message;
    const enabled = data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled;

    db.prepare(`
        UPDATE accounts
        SET label = ?, username = ?, password = ?, pdf_password = ?,
            document_types = ?, skip_submenus = ?, feedback_message = ?,
            enabled = ?, updated_at = datetime('now')
        WHERE id = ?
    `).run(label, username, password, pdfPassword, docTypes, skipSubmenus, feedbackMsg, enabled, id);

    return getAccount(id, false);
}

function deleteAccount(id) {
    const db = getDb();
    if (!db) return false;
    db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    const sessionFile = path.join(SESSIONS_DIR, `${id}.json`);
    if (fs.existsSync(sessionFile)) {
        try { fs.unlinkSync(sessionFile); } catch {}
    }
    return true;
}

function updateAccountStatus(id, status, lastError = null) {
    const db = getDb();
    if (!db || !id) return;
    try {
        db.prepare(`
            UPDATE accounts
            SET status = ?,
                last_error = ?,
                last_run_at = CASE WHEN ? = 'RUNNING' THEN datetime('now') ELSE last_run_at END,
                updated_at = datetime('now')
            WHERE id = ?
        `).run(status, lastError, status, id);
    } catch {}
}

function saveAccountSession(id, sessionObj) {
    const db = getDb();
    if (!db || !id) throw new Error('Account ID diperlukan');
    const serialized = JSON.stringify(sessionObj, null, 2);
    db.prepare(`UPDATE accounts SET session_json = ?, updated_at = datetime('now') WHERE id = ?`).run(serialized, id);
    fs.mkdirSync(SESSIONS_DIR, { recursive: true });
    fs.writeFileSync(path.join(SESSIONS_DIR, `${id}.json`), serialized, 'utf8');
    return getAccount(id, false);
}

function clearAccountSession(id) {
    const db = getDb();
    if (!db || !id) return;
    db.prepare(`UPDATE accounts SET session_json = NULL, updated_at = datetime('now') WHERE id = ?`).run(id);
    const sessionFile = path.join(SESSIONS_DIR, `${id}.json`);
    if (fs.existsSync(sessionFile)) {
        try { fs.unlinkSync(sessionFile); } catch {}
    }
}

module.exports = {
    listAccounts,
    getAccount,
    createAccount,
    updateAccount,
    deleteAccount,
    updateAccountStatus,
    saveAccountSession,
    clearAccountSession
};
