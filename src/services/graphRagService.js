/**
 * Hybrid LLM GraphRAG Service (v2)
 * Extracts structured causal Knowledge Graph (ringkasan_inti, dynamic nodes, causal edges)
 * once per document using the configured Generic LLM and caches it in `documents.graph_json`.
 */

const { getDb, safeJsonParse } = require('../db/connection');
const { callChatCompletion } = require('../../llmService');

function extractJsonObject(raw) {
    const txt = String(raw || '').trim();
    const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const body = fenced ? fenced[1].trim() : txt;
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return safeJsonParse(body.slice(start, end + 1), null);
    return safeJsonParse(body, null);
}

const GRAPHRAG_SYSTEM_PROMPT = `Anda adalah arsitek Knowledge Graph untuk naskah dinas & regulasi/SOP BPJS Ketenagakerjaan.
Ekstrak HANYA JSON valid (tanpa teks tambahan) berisi poin-poin paling penting, keputusan/permohonan, kronologi/kendala, dasar hukum/pasal/SOP, referensi surat lain, pihak/pejabat/unit, dan garis hubungan sebab-akibat yang manusiawi.

Skema JSON WAJIB:
{
  "ringkasan_inti": "1-2 kalimat ringkasan manusiawi inti dokumen",
  "nodes": [
    {
      "key": "slug_unik_pendek",
      "type": "pillar | rule | actor",
      "category": "Keputusan/Permohonan | Kronologi/Kendala | Dasar Hukum/Pasal | Referensi Surat | Pihak/Unit | Tenggat/SLA | Pelaksanaan",
      "label": "Label singkat & sangat bermakna (maks 34 karakter)",
      "detail": "Penjelasan lengkap poin penting ini secara manusiawi",
      "quote": "Kutipan singkat asli dari dokumen yang mendukung poin ini"
    }
  ],
  "edges": [
    {
      "from": "DOC atau key node sumber",
      "to": "key node tujuan",
      "label": "kata kerja relasi dinamis singkat (2-5 kata, misal: 'gagal transfer karena', 'memenuhi kewajiban pasal', 'merujuk surat cabang', 'mendasari permohonan', 'disposisi oleh')"
    }
  ]
}

Aturan ketat:
- Buat 7 hingga 11 node paling penting (JANGAN terlewat poin krusial seperti kode klaim, error sistem, sisa hari SLA, pasal & bunyi syaratnya, nomor surat rujukan, nominal/biaya/jadwal, atau pihak terkait).
- Setiap node WAJIB terhubung minimal oleh 1 edge (hubungkan node -> node bila ada rantai sebab-akibat!).
- Gunakan type="pillar" untuk inti/kronologi/kendala/pelaksanaan/tenggat, type="rule" untuk pasal/regulasi/SOP/surat rujukan/kode kasus/error, type="actor" untuk pejabat/komite/KAP/unit/peserta kunci.`;

async function extractDocumentKnowledgeGraph(doc, settings = {}) {
    if (!doc) return null;
    const provider = settings.llm_provider || 'openai_compatible';
    const hasKey = !!(settings.llm_api_key || (provider === 'openai_compatible' && settings.llm_base_url && settings.llm_base_url.includes('localhost')));
    if (!hasKey || !settings.llm_model) return null;

    const bodyText = String(doc.pdf_text || '').slice(0, 6500);
    const disp = typeof doc.disposisi_json === 'string' ? safeJsonParse(doc.disposisi_json, {}) : (doc.disposisi || {});
    const detailDisp = typeof doc.detail_disposisi_json === 'string' ? safeJsonParse(doc.detail_disposisi_json, []) : (doc.detail_disposisi || []);
    if (!bodyText && !doc.perihal && (!detailDisp || detailDisp.length === 0)) return null;

    const userPrompt = `DOKUMEN: ${doc.nomor_naskah || doc.id}
PERIHAL: ${doc.perihal || '-'}
TANGGAL: ${doc.tanggal || '-'}
PENGIRIM: ${doc.pengirim || '-'}
DISPOSISI: ${JSON.stringify(disp)}
DETAIL DISPOSISI: ${JSON.stringify((detailDisp || []).slice(0, 5))}

ISI NASKAH PDF:
${bodyText || '(Tidak ada teks PDF)'}`;

    try {
        const res = await callChatCompletion(GRAPHRAG_SYSTEM_PROMPT, userPrompt, settings, 2200);
        const parsed = extractJsonObject(res.text);
        if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) return null;

        const graphObj = {
            version: 2,
            model: res.model || settings.llm_model,
            generated_at: new Date().toISOString(),
            ringkasan_inti: String(parsed.ringkasan_inti || '').trim(),
            nodes: parsed.nodes.slice(0, 14).map((n, i) => ({
                key: String(n.key || `n${i}`),
                type: ['pillar', 'rule', 'actor'].includes(n.type) ? n.type : 'pillar',
                category: String(n.category || 'Konteks').slice(0, 32),
                label: String(n.label || n.key || `Poin ${i + 1}`).slice(0, 38),
                detail: String(n.detail || '').slice(0, 600),
                quote: String(n.quote || '').slice(0, 400)
            })),
            edges: (Array.isArray(parsed.edges) ? parsed.edges : []).slice(0, 24).map(e => ({
                from: String(e.from || 'DOC'),
                to: String(e.to || ''),
                label: String(e.label || 'terkait').slice(0, 38)
            })).filter(e => e.to && e.from !== e.to)
        };
        return graphObj;
    } catch {
        return null;
    }
}

function saveDocumentGraph(docId, graphObj) {
    if (!docId || !graphObj) return false;
    const db = getDb();
    if (!db) return false;
    try {
        db.prepare(`UPDATE documents SET graph_json = ?, updated_at = datetime('now') WHERE id = ?`)
            .run(JSON.stringify(graphObj), docId);
        return true;
    } catch {
        return false;
    }
}

module.exports = {
    extractDocumentKnowledgeGraph,
    saveDocumentGraph
};
