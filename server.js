/**
 * SIDIA Dashboard Server v2.0 (Enterprise Modular Entry Point)
 */

require('dotenv').config();

const http = require('http');
const fs = require('fs');
const path = require('path');
const { AccountPool } = require('./accountPool');
const { createLogger } = require('./src/utils/logger');
const { sendFile, isAllowedRequest } = require('./src/http/helpers');
const { handleSystemRoutes } = require('./src/http/routes/systemRoutes');
const { handleAccountsRoutes } = require('./src/http/routes/accountsRoutes');
const { handleSettingsRoutes } = require('./src/http/routes/settingsRoutes');
const { handleTelemetryRoutes } = require('./src/http/routes/telemetryRoutes');
const { handleThreadsRoutes } = require('./src/http/routes/threadsRoutes');

const log = createLogger('SERVER');
const PORT = parseInt(process.env.PORT || process.env.DASHBOARD_PORT, 10) || 3333;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const CHART_JS = path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json'
};

const pool = new AccountPool();

const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];

    if (!isAllowedRequest(req, PORT)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        return res.end('Forbidden');
    }

    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
        return sendFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url === '/vendor/chart.js') {
        return sendFile(res, CHART_JS, 'application/javascript; charset=utf-8');
    }

    if (req.method === 'GET' && !url.startsWith('/api/')) {
        const safePath = path.normalize(url).replace(/^(\.\.[\/\\])+/, '');
        const filePath = path.join(PUBLIC_DIR, safePath);
        if (filePath.startsWith(PUBLIC_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const ext = path.extname(filePath).toLowerCase();
            return sendFile(res, filePath, MIME_TYPES[ext] || 'application/octet-stream');
        }
    }

    const routes = [handleSystemRoutes, handleAccountsRoutes, handleSettingsRoutes, handleTelemetryRoutes, handleThreadsRoutes];
    for (const handler of routes) {
        const handled = await handler(req, res, url, pool);
        if (handled !== false) return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
});

server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
        log.error(`Port ${PORT} is already in use. Run stop.bat first or set PORT in .env.`);
    } else {
        log.error('Server error', { error: err.message });
    }
    process.exit(1);
});

server.listen(PORT, HOST, () => {
    log.info(`SIDIA Dashboard v2.0 running at http://localhost:${PORT}`);
    if (process.argv.includes('--autorun')) {
        log.info('Auto-run enabled, starting enabled accounts...');
        pool.startAllEnabled(process.argv.includes('--headless'));
    }
});

function shutdown() {
    log.info('Graceful shutdown initiated...');
    pool.stopAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
