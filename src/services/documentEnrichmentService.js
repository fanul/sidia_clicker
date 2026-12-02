/**
 * Document Enrichment Service (v2)
 * Orchestrates toggleable Telemetry Crawling, Full PDF Download + Vector Embedding,
 * and LLM Contextual Feedback generation cleanly outside documentProcessor.js.
 */

const chalk = require('chalk');
const {
    extractDocId,
    saveDocumentTelemetry,
    saveDocumentPdfAndChunks,
    saveDocumentLlmReply,
    searchDocumentVectors,
    getAppSettings
} = require('../../db');
const { scrapeDocumentTelemetry, emitTelemetry } = require('../../telemetryScraper');
const { downloadAndExtractFullPdf } = require('../../pdfDownloader');
const { createEmbedding, embedChunks, generateContextualFeedback } = require('../../llmService');
const { correlateDocumentToThread } = require('./threadCorrelatorService');
const { extractDocumentKnowledgeGraph, saveDocumentGraph } = require('./graphRagService');

function buildTelemetryChunks(crawledTelemetry) {
    if (!crawledTelemetry) return [];
    const disp = crawledTelemetry.disposisi || {};
    const detailText = (crawledTelemetry.detail_disposisi || [])
        .map((d, i) => `${i + 1}. ${d.dari || '-'} -> ${d.kepada || '-'}: ${d.pesan || d.raw || '-'} (${d.date || '-'})`)
        .join('\n');
    const fbText = (crawledTelemetry.feedback_staff_lain || [])
        .map((f, i) => `${i + 1}. ${f.nama || 'Staff'}: ${f.pesan || f.raw || '-'} (${f.date || '-'})`)
        .join('\n');
    const dispOtherText = (crawledTelemetry.disposisi_staff_lain || [])
        .map((d, i) => `${i + 1}. ${d.dari || '-'} -> ${d.kepada || '-'}: ${d.pesan || d.raw || '-'}`)
        .join('\n');

    const content = [
        `Nomor Naskah: ${crawledTelemetry.nomor_naskah || '-'}`,
        `Perihal: ${crawledTelemetry.perihal || '-'}`,
        `Pengirim: ${crawledTelemetry.pengirim || disp.dari || '-'}`,
        `Tanggal: ${crawledTelemetry.tanggal || disp.date || '-'}`,
        `Disposisi Dari: ${disp.dari || '-'} | Kepada: ${disp.kepada || '-'} | Pesan: ${disp.pesan || '-'}`,
        detailText ? `Detail Disposisi:\n${detailText}` : '',
        fbText ? `Feedback Staff Lain:\n${fbText}` : '',
        dispOtherText ? `Disposisi Staff Lain:\n${dispOtherText}` : ''
    ].filter(Boolean).join('\n');

    return [{ index: 0, source_type: 'disposisi', content }];
}

async function enrichDocumentBeforeFeedback(page, currentUrl, docId, targetIndex, config = {}) {
    const appSettings = config.appSettings || getAppSettings();
    const enableTelemetry = config.enableTelemetryCrawl !== undefined
        ? config.enableTelemetryCrawl
        : appSettings.enable_telemetry_crawl !== 'false';
    const enablePdf = config.enablePdfDownload !== undefined
        ? config.enablePdfDownload
        : appSettings.enable_pdf_download !== 'false';
    const enableLlm = config.enableLlmFeedback !== undefined
        ? config.enableLlmFeedback
        : appSettings.enable_llm_feedback === 'true';

    const effectiveDocId = docId || extractDocId(currentUrl, `row_${targetIndex}_${Date.now()}`);
    let crawledTelemetry = null;
    let pdfResult = null;

    if (enableTelemetry) {
        try {
            crawledTelemetry = await scrapeDocumentTelemetry(page);
            saveDocumentTelemetry(effectiveDocId, config.accountId, crawledTelemetry);
        } catch (err) {
            console.log(chalk.yellow(`      ⚠ Crawling telemetri dilewati: ${err.message}`));
        }
    }

    if (enablePdf) {
        try {
            pdfResult = await downloadAndExtractFullPdf(page, effectiveDocId, { ...config, appSettings });
            if (!pdfResult || !pdfResult.ok) {
                console.log(chalk.yellow('      ↻ Mencoba ulang download Full PDF (percobaan 2/2)...'));
                await new Promise(r => setTimeout(r, 2000));
                pdfResult = await downloadAndExtractFullPdf(page, effectiveDocId, { ...config, appSettings });
            }
            // Auto-extract Nomor Naskah & Judul/Perihal from PDF text if missing from DOM
            if (pdfResult && pdfResult.ok && pdfResult.pdf_text) {
                const txt = pdfResult.pdf_text;
                const noMatch = txt.match(/(?:Nomor|No\.?)\s*[:\-]\s*([A-Z0-9\/\.\-_ ]{4,45})/i);
                const perihalMatch = txt.match(/(?:Perihal|Hal)\s*[:\-]\s*([^\n]{5,140})/i);
                const headingMatch = txt.match(/\[Halaman 1\]\s*\n\s*(SURAT\s+PERINTAH|MEMO\s+INTERNAL|MEMO\s+EKSTERNAL|NOTA\s+DINAS|SURAT\s+UNDANGAN|BERITA\s+ACARA|SURAT\s+EDARAN)/i);
                const untukMatch = txt.match(/Untuk\s*[:\-]\s*\n?\s*([^\n]{8,120})/i);
                const parsedNomor = noMatch ? noMatch[1].trim() : null;
                let parsedPerihal = perihalMatch ? perihalMatch[1].trim() : null;
                if (!parsedPerihal && headingMatch) {
                    parsedPerihal = untukMatch
                        ? `${headingMatch[1].trim()} - ${untukMatch[1].trim().replace(/[,.;]+$/, '')}`
                        : headingMatch[1].trim();
                }
                if (parsedNomor || parsedPerihal) {
                    if (crawledTelemetry) {
                        if (!crawledTelemetry.nomor_naskah && parsedNomor) crawledTelemetry.nomor_naskah = parsedNomor;
                        if (!crawledTelemetry.perihal && parsedPerihal) crawledTelemetry.perihal = parsedPerihal;
                    }
                    const dbConn = require('../db/connection').getDb();
                    if (dbConn) {
                        dbConn.prepare(`
                            UPDATE documents
                            SET nomor_naskah = COALESCE(NULLIF(nomor_naskah, ''), ?),
                                perihal = COALESCE(NULLIF(perihal, ''), ?)
                            WHERE id = ?
                        `).run(parsedNomor, parsedPerihal, effectiveDocId);
                    }
                }
            }
        } catch (err) {
            console.log(chalk.yellow(`      ⚠ Download/ekstrak PDF dilewati: ${err.message}`));
        }
    }

    // Blocking Vector Embedding Pipeline: MUST finish embedding & saving before moving to next step/document
    if (enableTelemetry || enablePdf) {
        try {
            const chunks = buildTelemetryChunks(crawledTelemetry);
            if (pdfResult && pdfResult.ok && Array.isArray(pdfResult.chunks)) {
                pdfResult.chunks.forEach((ch, idx) => {
                    chunks.push({
                        index: idx + 1,
                        source_type: 'pdf',
                        content: ch.content,
                        metadata: { extractor: pdfResult.pdf_extractor, pages: pdfResult.pdf_pages }
                    });
                });
            }

            let finalChunks = chunks;
            if (chunks.length > 0 && appSettings.embedding_model) {
                const embProvider = appSettings.embedding_provider || 'openai_compatible';
                console.log(chalk.cyan(`      🧬 [EMBED] Memulai embedding ${chunks.length} chunk telemetri/PDF ke Vector DB (${embProvider}/${appSettings.embedding_model})...`));
                emitTelemetry({
                    stage: 'pdf_vector',
                    stageLabel: 'Embedding ke Vector DB',
                    detail: `Menunggu embedding ${chunks.length} chunk (${appSettings.embedding_model})...`
                });

                finalChunks = [];
                let embeddedCount = 0;
                for (let i = 0; i < chunks.length; i++) {
                    const ch = chunks[i];
                    const emb = await createEmbedding(ch.content, appSettings);
                    if (Array.isArray(emb) && emb.length > 0) {
                        embeddedCount++;
                        console.log(chalk.gray(`      🧬 [EMBED] Chunk ${i + 1}/${chunks.length} (${ch.source_type}) selesai — ${emb.length} dimensi`));
                    } else {
                        console.log(chalk.yellow(`      ⚠ [EMBED] Chunk ${i + 1}/${chunks.length} gagal di-embed (tersimpan sebagai teks)`));
                    }
                    finalChunks.push({
                        ...ch,
                        embedding: emb,
                        embedding_model: emb ? appSettings.embedding_model : null
                    });
                }

                saveDocumentPdfAndChunks(effectiveDocId, config.accountId, pdfResult || {}, finalChunks);
                console.log(chalk.green(`      ✓ [EMBED] Selesai! ${embeddedCount}/${chunks.length} chunk ter-embed & tersimpan ke Vector DB.`));
                emitTelemetry({
                    stage: 'pdf_vector',
                    stageLabel: 'Vector DB Tersimpan',
                    detail: `Selesai embed ${embeddedCount}/${chunks.length} chunk ke Vector DB`
                });
            } else if (chunks.length > 0) {
                saveDocumentPdfAndChunks(effectiveDocId, config.accountId, pdfResult || {}, finalChunks);
            }

            // Auto-correlate memo to existing or new Case Thread (blocking)
            try {
                const primaryEmb = finalChunks.find(c => Array.isArray(c.embedding))?.embedding || null;
                correlateDocumentToThread(effectiveDocId, primaryEmb);
            } catch {}

            // Hybrid LLM GraphRAG: extract causal knowledge graph once and cache in documents.graph_json
            try {
                const docForGraph = {
                    id: effectiveDocId,
                    nomor_naskah: crawledTelemetry?.nomor_naskah || '',
                    perihal: crawledTelemetry?.perihal || '',
                    pengirim: crawledTelemetry?.pengirim || '',
                    tanggal: crawledTelemetry?.tanggal || '',
                    disposisi: crawledTelemetry?.disposisi || {},
                    detail_disposisi: crawledTelemetry?.detail_disposisi || [],
                    pdf_text: pdfResult?.pdf_text || ''
                };
                const kg = await extractDocumentKnowledgeGraph(docForGraph, appSettings);
                if (kg) {
                    saveDocumentGraph(effectiveDocId, kg);
                    console.log(chalk.cyan(`      🧠 [GraphRAG] ${kg.nodes.length} node & ${kg.edges.length} relasi sebab-akibat tersimpan (${kg.model})`));
                }
            } catch {}
        } catch (err) {
            console.log(chalk.yellow(`      ⚠ [EMBED] Pipeline Vector DB error: ${err.message}`));
        }
    }

    return { effectiveDocId, appSettings, enableLlm, crawledTelemetry, pdfResult };
}

async function resolveFeedbackMessage(enrichment, config = {}) {
    const defaultMsg = config.feedbackMessage || 'dipedomani dan dilaksanakan';
    if (!enrichment || !enrichment.enableLlm) return defaultMsg;

    const { effectiveDocId, appSettings, crawledTelemetry, pdfResult } = enrichment;
    let similarChunks = [];
    try {
        const seed = `${crawledTelemetry?.perihal || ''} ${crawledTelemetry?.disposisi?.pesan || ''} ${(pdfResult?.pdf_text || '').slice(0, 500)}`.trim();
        if (seed) {
            const qEmb = await createEmbedding(seed, appSettings);
            similarChunks = searchDocumentVectors(qEmb, 4, config.accountId, seed.slice(0, 80));
        }
    } catch {}

    const llmOut = await generateContextualFeedback({
        telemetry: crawledTelemetry || {},
        pdfText: (pdfResult && pdfResult.pdf_text) || '',
        similarChunks,
        settings: appSettings,
        fallbackMessage: defaultMsg
    });

    if (llmOut.usedLlm && effectiveDocId) {
        saveDocumentLlmReply(effectiveDocId, llmOut.reply, llmOut.model);
    }
    return llmOut.reply || defaultMsg;
}

module.exports = {
    enrichDocumentBeforeFeedback,
    resolveFeedbackMessage
};
