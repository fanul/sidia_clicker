/**
 * SIDIA Full PDF Downloader & Python Extractor Bridge
 * Flow:
 *  1. Configure CDP download directory -> data/pdfs/<accountId>/<docId>
 *  2. Click button containing <span class="v-btn__content">Full PDF</span>
 *  3. Wait for password verification dialog (<input autocomplete="current-password" type="password">)
 *  4. Type account PDF password (or login password) and dispatch input/change events
 *  5. Wait for "Verifikasi" button in .v-card__actions to become enabled, then click it
 *  6. Wait for .pdf download completion, compute SHA-256, and run python/pdf_worker.py
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const chalk = require('chalk');
const { sleep } = require('./utils');
const { emitTelemetry } = require('./telemetryScraper');

const ROOT_DIR = __dirname;
const PDF_BASE_DIR = path.join(ROOT_DIR, 'data', 'pdfs');

function getPythonExecutable() {
    const venvWin = path.join(ROOT_DIR, '.venv', 'Scripts', 'python.exe');
    if (fs.existsSync(venvWin)) return venvWin;
    const venvUnix = path.join(ROOT_DIR, '.venv', 'bin', 'python');
    if (fs.existsSync(venvUnix)) return venvUnix;
    return 'python';
}

function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    hash.update(fs.readFileSync(filePath));
    return hash.digest('hex');
}

function runPdfWorker(pdfPath, engine = 'auto', password = '') {
    return new Promise((resolve) => {
        const pyExe = getPythonExecutable();
        const script = path.join(ROOT_DIR, 'python', 'pdf_worker.py');
        const args = [script, '--pdf', pdfPath, '--engine', engine || 'auto'];
        if (password) args.push('--password', password);
        execFile(
            pyExe,
            args,
            {
                cwd: ROOT_DIR,
                env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
                maxBuffer: 50 * 1024 * 1024,
                timeout: 120000
            },
            (err, stdout, stderr) => {
                if (stdout && stdout.trim()) {
                    try {
                        const parsed = JSON.parse(stdout.trim());
                        return resolve(parsed);
                    } catch {}
                }
                resolve({ ok: false, error: err ? err.message : (stderr || 'Empty output from pdf_worker.py') });
            }
        );
    });
}

async function waitForDownloadedPdf(downloadDir, existingFiles, timeoutMs = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (fs.existsSync(downloadDir)) {
            const files = fs.readdirSync(downloadDir);
            const inProgress = files.some(f => f.endsWith('.crdownload') || f.endsWith('.tmp'));
            const newPdfs = files.filter(f => f.toLowerCase().endsWith('.pdf') && !existingFiles.has(f));
            if (newPdfs.length > 0 && !inProgress) {
                const fullPath = path.join(downloadDir, newPdfs[0]);
                const stat = fs.statSync(fullPath);
                if (stat.size > 0) return fullPath;
            }
        }
        await sleep(500);
    }
    return null;
}

/**
 * Click Full PDF -> Enter Password -> Click Verifikasi -> Extract text via Python worker
 */
async function downloadAndExtractFullPdf(page, docId, config = {}) {
    const accountKey = (config.accountId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeDocId = (docId || ('doc_' + Date.now())).replace(/[^a-zA-Z0-9_-]/g, '');
    const downloadDir = path.join(PDF_BASE_DIR, accountKey, safeDocId);
    fs.mkdirSync(downloadDir, { recursive: true });

    const password = config.pdfPassword || config.password || '';
    const extractorEngine = (config.appSettings && config.appSettings.pdf_extractor_engine) || 'auto';

    try {
        // Check if PDF already exists for this docId
        const existingPdfs = fs.readdirSync(downloadDir).filter(f => f.toLowerCase().endsWith('.pdf'));
        if (existingPdfs.length > 0) {
            const cachedPath = path.join(downloadDir, existingPdfs[0]);
            console.log(chalk.gray(`      📄 Full PDF sudah ada di cache lokal: ${existingPdfs[0]}`));
            const extracted = await runPdfWorker(cachedPath, extractorEngine);
            return {
                ok: true,
                cached: true,
                pdf_path: cachedPath,
                pdf_sha256: sha256File(cachedPath),
                pdf_pages: extracted.ok ? extracted.pages : 0,
                pdf_extractor: extracted.ok ? extracted.extractor : 'none',
                pdf_text: extracted.ok ? extracted.text : '',
                chunks: extracted.ok ? extracted.chunks : []
            };
        }

        // 1. Configure CDP download behavior (both Browser-level and Page-level for Chrome compatibility)
        const client = await page.target().createCDPSession();
        try {
            await client.send('Browser.setDownloadBehavior', {
                behavior: 'allow',
                downloadPath: downloadDir,
                eventsEnabled: true
            });
        } catch {}
        try {
            await client.send('Page.setDownloadBehavior', {
                behavior: 'allow',
                downloadPath: downloadDir
            });
        } catch {}

        // Also intercept direct PDF HTTP responses (XHR/Fetch/Blob/inline viewer) after Verifikasi click
        let interceptedPdfPath = null;
        const onPdfResponse = async (res) => {
            if (interceptedPdfPath) return;
            try {
                const headers = res.headers() || {};
                const ct = String(headers['content-type'] || '').toLowerCase();
                const cd = String(headers['content-disposition'] || '').toLowerCase();
                const resUrl = res.url().toLowerCase();
                const isPdf = ct.includes('application/pdf') || cd.includes('.pdf') || (ct.includes('octet-stream') && (resUrl.includes('pdf') || resUrl.includes('download')));
                if (isPdf && res.status() >= 200 && res.status() < 300) {
                    const buf = await res.buffer();
                    if (buf && buf.length > 500 && buf.slice(0, 4).toString('utf8') === '%PDF') {
                        const outPath = path.join(downloadDir, `${safeDocId}.pdf`);
                        fs.writeFileSync(outPath, buf);
                        interceptedPdfPath = outPath;
                        console.log(chalk.green(`      ✓ PDF ditangkap langsung dari HTTP response (${Math.round(buf.length / 1024)} KB)`));
                    }
                }
            } catch {}
        };
        page.on('response', onPdfResponse);

        // 2. Find & click "Full PDF" button (<span class="v-btn__content">Full PDF</span>)
        console.log(chalk.cyan('      📥 Mencari tombol "Full PDF"...'));
        const clickedFullPdf = await page.evaluate(() => {
            const spans = Array.from(document.querySelectorAll('span.v-btn__content, button, a'));
            for (const el of spans) {
                const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
                if (/^Full\s*PDF$/i.test(txt)) {
                    const btn = el.closest('button, a, .v-btn') || el;
                    const rect = btn.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                        btn.scrollIntoView({ behavior: 'instant', block: 'center' });
                        btn.click();
                        return true;
                    }
                }
            }
            return false;
        });

        if (!clickedFullPdf) {
            console.log(chalk.yellow('      ⚠ Tombol "Full PDF" tidak ditemukan di halaman ini'));
            return { ok: false, reason: 'full_pdf_button_not_found' };
        }

        emitTelemetry({
            stage: 'pdf_vector',
            stageLabel: 'Download Full PDF & Verifikasi',
            detail: 'Mengklik tombol Full PDF & menunggu modal verifikasi...'
        });

        await sleep(1200);

        // 3. Check if password verification modal appeared
        const passwordSelector = 'input[autocomplete="current-password"][type="password"], .v-dialog--active input[type="password"], input[type="password"]';
        let passwordInput = null;
        try {
            passwordInput = await page.waitForSelector(passwordSelector, { visible: true, timeout: 6000 });
        } catch {}

        const existingBefore = new Set(fs.readdirSync(downloadDir));

        if (passwordInput) {
            if (!password) {
                console.log(chalk.yellow('      ⚠ Modal password PDF muncul, tetapi password akun/PDF belum diisi'));
                return { ok: false, reason: 'missing_pdf_password' };
            }

            console.log(chalk.gray('      🔑 Memasukkan kata sandi verifikasi Full PDF...'));
            await passwordInput.click({ clickCount: 3 });
            await page.keyboard.press('Backspace');
            await passwordInput.type(password, { delay: 35 });

            // Trigger Vue/Vuetify v-model reactivity explicitly
            await page.evaluate((sel, pwd) => {
                const inp = document.querySelector(sel);
                if (inp) {
                    if (inp.value !== pwd) inp.value = pwd;
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    inp.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }, passwordSelector, password);

            await sleep(600);

            // 4. Wait for "Verifikasi" button inside .v-card__actions to become enabled, then click
            const verifikasiClicked = await page.evaluate(async () => {
                const findVerifikasi = () => {
                    const containers = Array.from(document.querySelectorAll('.v-dialog--active .v-card__actions, .v-card__actions'));
                    for (const box of containers) {
                        const btns = Array.from(box.querySelectorAll('button'));
                        for (const btn of btns) {
                            const txt = (btn.textContent || '').replace(/\s+/g, ' ').trim();
                            if (/^Verifikasi$/i.test(txt)) return btn;
                        }
                    }
                    return null;
                };

                for (let i = 0; i < 20; i++) {
                    const btn = findVerifikasi();
                    if (btn && !btn.disabled && !btn.classList.contains('v-btn--disabled')) {
                        btn.click();
                        return true;
                    }
                    await new Promise(r => setTimeout(r, 250));
                }
                return false;
            });

            if (!verifikasiClicked) {
                console.log(chalk.yellow('      ⚠ Tombol "Verifikasi" tetap nonaktif atau tidak ditemukan'));
                // Close modal cleanly via Batal if stuck
                await page.evaluate(() => {
                    const btns = Array.from(document.querySelectorAll('.v-dialog--active .v-card__actions button'));
                    const batal = btns.find(b => /Batal/i.test(b.textContent || ''));
                    if (batal) batal.click();
                });
                return { ok: false, reason: 'verifikasi_button_disabled' };
            }

            console.log(chalk.green('      ✓ Verifikasi PDF diklik, menunggu unduhan selesai...'));
        }

        // 5. Wait for downloaded .pdf file (from either disk download or intercepted HTTP response)
        let pdfPath = interceptedPdfPath;
        if (!pdfPath) {
            pdfPath = await waitForDownloadedPdf(downloadDir, existingBefore, 35000);
        }
        page.off('response', onPdfResponse);
        if (!pdfPath && interceptedPdfPath) pdfPath = interceptedPdfPath;

        if (!pdfPath) {
            console.log(chalk.yellow('      ⚠ File PDF tidak selesai diunduh dalam batas waktu'));
            return { ok: false, reason: 'download_timeout' };
        }

        const hash = sha256File(pdfPath);
        console.log(chalk.green(`      ✓ Full PDF terunduh: ${path.basename(pdfPath)} (SHA256: ${hash.slice(0, 12)}...)`));

        // 6. Run Python worker: unlock + remove watermark copy (_clean.pdf) -> extract text & chunks
        console.log(chalk.cyan('      🐍 Membuka lock, membersihkan watermark PDF (_clean.pdf) & mengekstrak teks...'));
        const extracted = await runPdfWorker(pdfPath, extractorEngine, password);
        const aiPdfPath = (extracted.ok && extracted.clean_pdf_path) ? extracted.clean_pdf_path : pdfPath;

        if (extracted.ok) {
            console.log(chalk.green(
                `      ✓ PDF bersih siap (${path.basename(aiPdfPath)}) | Watermark dibersihkan: ${extracted.watermark_streams_removed || 0} layer | ` +
                `${extracted.pages} hal (${extracted.extractor}), ${extracted.char_count} karakter, ${(extracted.chunks || []).length} chunks`
            ));
        } else {
            console.log(chalk.yellow(`      ⚠ Ekstraksi PDF peringatan: ${extracted.error}`));
        }

        emitTelemetry({
            stage: 'pdf_vector',
            stageLabel: 'PDF Bersih & Vector Siap',
            detail: `Clean PDF ${extracted.ok ? `${extracted.pages} hal (WM -${extracted.watermark_streams_removed || 0})` : 'tersimpan'} • ${(extracted.chunks || []).length} chunks`,
            pdfInfo: {
                filename: path.basename(aiPdfPath),
                pages: extracted.ok ? extracted.pages : 0,
                extractor: extracted.ok ? extracted.extractor : 'none',
                chunks: (extracted.chunks || []).length
            }
        });

        return {
            ok: true,
            pdf_path: aiPdfPath,
            original_pdf_path: pdfPath,
            pdf_sha256: sha256File(aiPdfPath),
            pdf_pages: extracted.ok ? extracted.pages : 0,
            pdf_extractor: extracted.ok ? extracted.extractor : 'none',
            pdf_text: extracted.ok ? extracted.text : '',
            chunks: extracted.ok ? extracted.chunks : []
        };
    } catch (err) {
        console.log(chalk.yellow(`      ⚠ Gagal download/ekstrak Full PDF: ${err.message}`));
        return { ok: false, reason: err.message };
    }
}

module.exports = {
    downloadAndExtractFullPdf,
    runPdfWorker
};
