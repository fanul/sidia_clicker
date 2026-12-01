/**
 * SIDIA Database Facade
 * Re-exports modular enterprise repositories while preserving 100% backward compatibility.
 */

const { getDb } = require('./src/db/connection');
const settingsRepo = require('./src/repositories/settingsRepo');
const accountRepo = require('./src/repositories/accountRepo');
const documentRepo = require('./src/repositories/documentRepo');
const vectorRepo = require('./src/repositories/vectorRepo');
const threadRepo = require('./src/repositories/threadRepo');

module.exports = {
    getDb,
    ...settingsRepo,
    ...accountRepo,
    ...documentRepo,
    ...vectorRepo,
    ...threadRepo
};
