/**
 * Multi-Account Parallel Execution Pool
 * Manages up to MAX_CONCURRENT_ACCOUNTS simultaneous `node index.js --account-id=<id>` workers.
 */

const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { listAccounts, getAccount, getAppSettings, updateAccountStatus } = require('./db');
const { readValues } = require('./settings');

const MAX_LOG_LINES = 500;
const LOG_FILE = path.join(__dirname, 'data', 'automation.log');

class AccountPool {
    constructor() {
        this.running = new Map(); // accountId -> { child, account, startedAt, logs, telemetry }
        this.queue = [];          // [{ accountId, headless }]
        this.globalLogs = this._loadRecentLogs();
        this.lastExitCode = null;
        this.startedAt = null;
        this.liveTelemetry = {
            activeAccounts: [],
            queuedAccounts: [],
            stage: 'idle',
            stageLabel: 'Standby',
            detail: 'Sistem Siap',
            currentAccount: null,
            currentMenu: '',
            currentDoc: 0,
            totalTarget: 0,
            completedDocs: 0,
            lastDocInfo: null,
            lastPdfInfo: null,
            lastLlmInfo: null
        };
    }

    _loadRecentLogs() {
        try {
            if (!fs.existsSync(LOG_FILE)) return [];
            const lines = fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean);
            return lines.slice(-150);
        } catch {
            return [];
        }
    }

    pushLog(chunk, accountId = null, label = null) {
        const prefix = label ? `[${label}] ` : '';
        const text = chunk.toString('utf8').replace(/\x1b\[[0-9;]*m/g, '');
        for (const rawLine of text.split(/\r?\n/)) {
            if (!rawLine) continue;

            // Parse structured telemetry emitted by workers: [TELEM] {...}
            const telemIdx = rawLine.indexOf('[TELEM] ');
            if (telemIdx !== -1) {
                try {
                    const payload = JSON.parse(rawLine.slice(telemIdx + 8));
                    this._ingestStructuredTelemetry(accountId, label, payload);
                } catch {}
                continue;
            }

            const line = prefix + rawLine;
            this.globalLogs.push(line);
            if (this.globalLogs.length > MAX_LOG_LINES) this.globalLogs.shift();

            if (accountId && this.running.has(accountId)) {
                const entry = this.running.get(accountId);
                entry.logs.push(rawLine);
                if (entry.logs.length > 200) entry.logs.shift();
                this._parseLegacyLine(entry, rawLine);
            }

            try {
                fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
                fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
            } catch {}
        }
    }

    _ingestStructuredTelemetry(accountId, label, payload) {
        const entry = accountId ? this.running.get(accountId) : null;
        if (entry) {
            entry.telemetry = { ...entry.telemetry, ...payload, updatedAt: Date.now() };
        }
        if (payload.stage) this.liveTelemetry.stage = payload.stage;
        if (payload.stageLabel) this.liveTelemetry.stageLabel = payload.stageLabel;
        if (payload.detail) this.liveTelemetry.detail = (label ? `[${label}] ` : '') + payload.detail;
        if (label) this.liveTelemetry.currentAccount = label;
        if (payload.menu) this.liveTelemetry.currentMenu = payload.menu;
        if (typeof payload.totalTarget === 'number') {
            if (entry) entry.telemetry.totalTarget = payload.totalTarget;
            this.liveTelemetry.totalTarget = payload.totalTarget;
        }
        if (payload.docInfo) this.liveTelemetry.lastDocInfo = payload.docInfo;
        if (payload.pdfInfo) this.liveTelemetry.lastPdfInfo = payload.pdfInfo;
        if (payload.llmInfo) this.liveTelemetry.lastLlmInfo = payload.llmInfo;
    }

    _parseLegacyLine(entry, rawLine) {
        const l = rawLine.trim();
        if (!l) return;
        const t = entry.telemetry;
        const label = entry.account.username;

        if (l.includes('Notifikasi SIDIA:') || l.includes('❌') || l.includes('💥') || l.includes('⚠')) {
            t.detail = l.slice(0, 110);
            this.liveTelemetry.lastError = l.slice(0, 140);
        } else if (l.includes('STEP 1:') || l.includes('Launching browser') || l.includes('Mencoba LOGIN')) {
            t.stage = 'auth'; t.stageLabel = 'Otentikasi & Sesi'; t.detail = l.slice(0, 90);
        } else if (l.includes('STEP 3:') || l.includes('Navigating to Naskah Masuk')) {
            t.stage = 'navigating'; t.stageLabel = 'Navigasi Inbox'; t.detail = 'Membuka menu Naskah Masuk';
        } else if (l.includes('Processing menu')) {
            const m = l.match(/Processing menu\s+\d+\/\d+:\s*(.+)/);
            if (m) { t.currentMenu = m[1].trim(); this.liveTelemetry.currentMenu = t.currentMenu; }
            t.stage = 'navigating'; t.stageLabel = 'Navigasi Inbox'; t.detail = `Membuka ${t.currentMenu || 'submenu'}`;
        } else if (l.includes('Processing document')) {
            t.currentDoc = (t.currentDoc || 0) + 1;
            t.stage = 'opening_doc'; t.stageLabel = 'Membuka & Crawling Naskah'; t.detail = `Membuka dokumen #${t.currentDoc}`;
        } else if (l.includes('[EMBED]') || l.includes('Full PDF') || l.includes('Mengunduh PDF')) {
            t.stage = 'pdf_vector'; t.stageLabel = 'Download PDF & Vector DB'; t.detail = l.slice(0, 95);
        } else if (l.includes('LLM') || l.includes('Typing feedback')) {
            t.stage = 'typing'; t.stageLabel = 'Sintesis Feedback AI'; t.detail = l.slice(0, 80);
        } else if (l.includes('Simpan') || l.includes('OK button')) {
            t.stage = 'saving'; t.stageLabel = 'Rating & Simpan'; t.detail = 'Menyimpan disposisi ke SIDIA';
        } else if (l.includes('Document processed successfully')) {
            t.completedDocs = (t.completedDocs || 0) + 1;
            this.liveTelemetry.completedDocs += 1;
        }

        const filteredTargetMatch = l.match(/\((\d+)\s+filtered target\)/i);
        if (filteredTargetMatch) {
            const n = parseInt(filteredTargetMatch[1], 10);
            t.totalTarget = (t.totalTarget || 0) + n;
            this.liveTelemetry.totalTarget = Math.max(this.liveTelemetry.totalTarget, t.totalTarget);
        }

        this.liveTelemetry.stage = t.stage || this.liveTelemetry.stage;
        this.liveTelemetry.stageLabel = t.stageLabel || this.liveTelemetry.stageLabel;
        this.liveTelemetry.detail = `[${label}] ${t.detail || l.slice(0, 70)}`;
        this.liveTelemetry.currentAccount = label;
        this.liveTelemetry.currentDoc = Math.max(this.liveTelemetry.currentDoc, t.currentDoc || 0);
    }

    getMaxConcurrent() {
        const s = getAppSettings();
        const n = parseInt(s.max_concurrent_accounts, 10);
        return Number.isFinite(n) && n >= 1 ? Math.min(n, 10) : 2;
    }

    startAccount(accountId, headless = false) {
        const account = getAccount(accountId, true);
        if (!account) return { ok: false, message: 'Akun tidak ditemukan' };
        if (this.running.has(accountId)) return { ok: false, message: `Akun ${account.username} sudah berjalan` };
        if (this.queue.some(q => q.accountId === accountId)) return { ok: false, message: `Akun ${account.username} sudah di antrean` };

        if (this.running.size === 0 && this.queue.length === 0) {
            this.startedAt = new Date();
            this.liveTelemetry.completedDocs = 0;
            this.liveTelemetry.currentDoc = 0;
            this.liveTelemetry.totalTarget = 0;
        }

        this.queue.push({ accountId, headless });
        updateAccountStatus(accountId, 'QUEUED', null);
        this.pushLog(`🕒 Akun ${account.username} masuk antrean worker...`, null, 'POOL');
        this._drainQueue();
        return { ok: true, message: `Akun ${account.username} dijadwalkan` };
    }

    startAllEnabled(headless = false) {
        const accounts = listAccounts(false).filter(a => a.enabled);
        if (accounts.length === 0) {
            return { ok: false, message: 'Tidak ada akun aktif. Tambahkan atau aktifkan minimal 1 akun terlebih dahulu.' };
        }
        let queued = 0;
        for (const acc of accounts) {
            const res = this.startAccount(acc.id, headless);
            if (res.ok) queued++;
        }
        return {
            ok: queued > 0,
            queued,
            maxConcurrent: this.getMaxConcurrent(),
            message: queued > 0
                ? `${queued} akun dijadwalkan (maks paralel: ${this.getMaxConcurrent()})`
                : 'Semua akun aktif sudah sedang berjalan'
        };
    }

    _drainQueue() {
        const maxConcurrent = this.getMaxConcurrent();
        while (this.running.size < maxConcurrent && this.queue.length > 0) {
            const next = this.queue.shift();
            this._spawnWorker(next.accountId, next.headless);
        }
    }

    _spawnWorker(accountId, headless) {
        const account = getAccount(accountId, true);
        if (!account) return;

        const args = ['index.js', `--account-id=${accountId}`];
        args.push(headless ? '--headless' : '--no-headless');

        const env = {
            ...process.env,
            ...readValues(),
            HEADLESS: headless ? 'true' : 'false',
            SIDIA_ACCOUNT_ID: accountId,
            SIDIA_USERNAME: account.username,
            SIDIA_PASSWORD: account.password
        };

        const child = spawn(process.execPath, args, { cwd: __dirname, env });
        const entry = {
            child,
            account,
            startedAt: new Date(),
            logs: [],
            telemetry: {
                accountId,
                username: account.username,
                label: account.label,
                stage: 'auth',
                stageLabel: 'Memulai Worker',
                detail: 'Meluncurkan browser...',
                currentMenu: '',
                currentDoc: 0,
                totalTarget: 0,
                completedDocs: 0
            }
        };

        this.running.set(accountId, entry);
        updateAccountStatus(accountId, 'RUNNING', null);
        this.pushLog(`🚀 Worker dimulai (headless=${headless}, paralel ${this.running.size}/${this.getMaxConcurrent()})`, accountId, account.username);

        child.stdout.on('data', chunk => this.pushLog(chunk, accountId, account.username));
        child.stderr.on('data', chunk => this.pushLog(chunk, accountId, account.username));
        child.on('error', err => {
            this.pushLog(`Failed to start: ${err.message}`, accountId, account.username);
            updateAccountStatus(accountId, 'ERROR', err.message);
        });
        child.on('close', code => {
            this.pushLog(`--- Worker selesai (exit code ${code}) ---`, accountId, account.username);
            this.lastExitCode = code;
            this.running.delete(accountId);
            updateAccountStatus(accountId, code === 0 ? 'DONE' : 'ERROR', code === 0 ? null : `Exit code ${code}`);
            if (this.running.size === 0 && this.queue.length === 0) {
                this.liveTelemetry.stage = code === 0 ? 'completed' : 'idle';
                this.liveTelemetry.stageLabel = code === 0 ? 'Semua Worker Selesai' : 'Berhenti dengan Error';
                this.liveTelemetry.detail = code === 0 ? 'Seluruh antrean akun selesai' : `Worker terakhir exit code ${code}`;
            }
            this._drainQueue();
        });
    }

    stopAccount(accountId) {
        this.queue = this.queue.filter(q => q.accountId !== accountId);
        const entry = this.running.get(accountId);
        if (!entry) {
            updateAccountStatus(accountId, 'IDLE', null);
            return false;
        }
        const pid = entry.child.pid;
        if (process.platform === 'win32') {
            execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {});
        } else {
            entry.child.kill('SIGTERM');
        }
        updateAccountStatus(accountId, 'STOPPED', null);
        this.pushLog(`⏹ Worker dihentikan oleh pengguna`, accountId, entry.account.username);
        return true;
    }

    stopAll() {
        const hadAny = this.running.size > 0 || this.queue.length > 0;
        for (const q of this.queue) updateAccountStatus(q.accountId, 'IDLE', null);
        this.queue = [];
        for (const accountId of Array.from(this.running.keys())) {
            this.stopAccount(accountId);
        }
        return hadAny;
    }

    getStatus() {
        const activeWorkers = [];
        for (const [accountId, entry] of this.running.entries()) {
            activeWorkers.push({
                accountId,
                username: entry.account.username,
                label: entry.account.label,
                startedAt: entry.startedAt,
                telemetry: entry.telemetry
            });
        }
        const isRunning = this.running.size > 0 || this.queue.length > 0;
        const pct = this.liveTelemetry.totalTarget > 0
            ? Math.min(100, Math.round((this.liveTelemetry.completedDocs / this.liveTelemetry.totalTarget) * 100))
            : (this.liveTelemetry.stage === 'completed' ? 100 : 0);

        return {
            running: isRunning,
            activeCount: this.running.size,
            queuedCount: this.queue.length,
            maxConcurrent: this.getMaxConcurrent(),
            activeWorkers,
            queuedAccountIds: this.queue.map(q => q.accountId),
            startedAt: this.startedAt,
            lastExitCode: this.lastExitCode,
            logs: this.globalLogs,
            telemetry: {
                ...this.liveTelemetry,
                activeWorkers,
                pct,
                elapsedSec: this.startedAt ? Math.round((Date.now() - this.startedAt.getTime()) / 1000) : 0
            }
        };
    }
}

module.exports = { AccountPool };
