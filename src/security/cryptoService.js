/**
 * Enterprise Encryption-at-Rest Service (AES-256-GCM)
 * Protects stored SIDIA passwords, PDF passwords, and LLM API keys in SQLite.
 * Backward-compatible: transparently reads legacy plaintext values if not prefixed.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PREFIX = 'enc:v1:';
const KEY_FILE = path.join(__dirname, '..', '..', 'data', '.master.key');
let cachedKey = null;

function getMasterKey() {
    if (cachedKey) return cachedKey;

    if (process.env.SIDIA_MASTER_KEY && process.env.SIDIA_MASTER_KEY.length >= 32) {
        cachedKey = crypto.createHash('sha256').update(process.env.SIDIA_MASTER_KEY).digest();
        return cachedKey;
    }

    const dir = path.dirname(KEY_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    if (fs.existsSync(KEY_FILE)) {
        const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
        if (hex.length === 64) {
            cachedKey = Buffer.from(hex, 'hex');
            return cachedKey;
        }
    }

    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
}

function isEncrypted(value) {
    return typeof value === 'string' && value.startsWith(PREFIX);
}

function encryptSecret(plaintext) {
    if (plaintext === null || plaintext === undefined || plaintext === '') return plaintext;
    const str = String(plaintext);
    if (isEncrypted(str)) return str;

    const key = getMasterKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function decryptSecret(value) {
    if (value === null || value === undefined || value === '') return '';
    const str = String(value);
    if (!isEncrypted(str)) return str; // Seamless migration from legacy plaintext

    try {
        const parts = str.slice(PREFIX.length).split(':');
        if (parts.length !== 3) return '';
        const [ivB64, tagB64, dataB64] = parts;
        const key = getMasterKey();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
        const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
        return dec.toString('utf8');
    } catch {
        return '';
    }
}

module.exports = {
    isEncrypted,
    encryptSecret,
    decryptSecret
};
