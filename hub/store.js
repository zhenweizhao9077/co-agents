'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SAFE_ENV = (typeof process !== 'undefined' && process && process.env) ? process.env : {};

function getDataDir() {
  return SAFE_ENV.CO_AGENTS_DATA_DIR
    ? path.resolve(SAFE_ENV.CO_AGENTS_DATA_DIR)
    : path.join(__dirname, 'data');
}

const DATA_DIR = getDataDir();
const STATE_FILE = path.join(DATA_DIR, 'state.json');

function ensureDataDir() {
  fs.mkdirSync(getDataDir(), { recursive: true });
}

function getStateFile() {
  return path.join(getDataDir(), 'state.json');
}

function createDefaultState() {
  return {
    pairToken: crypto.randomBytes(18).toString('hex'),
    collabThreads: [],
    localThreads: [],
    pendingApprovals: [],
    updatedAt: new Date().toISOString()
  };
}

function loadState() {
  ensureDataDir();
  const stateFile = getStateFile();
  if (!fs.existsSync(stateFile)) {
    const init = createDefaultState();
    saveState(init);
    return init;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!parsed.pairToken) parsed.pairToken = crypto.randomBytes(18).toString('hex');
    if (!Array.isArray(parsed.collabThreads)) parsed.collabThreads = [];
    if (!Array.isArray(parsed.localThreads)) parsed.localThreads = [];
    if (!Array.isArray(parsed.pendingApprovals)) parsed.pendingApprovals = [];
    return parsed;
  } catch {
    const init = createDefaultState();
    saveState(init);
    return init;
  }
}

function saveState(state) {
  ensureDataDir();
  const stateFile = getStateFile();
  state.updatedAt = new Date().toISOString();
  const tmp = stateFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, stateFile);
}

module.exports = {
  DATA_DIR,
  STATE_FILE,
  getDataDir,
  getStateFile,
  loadState,
  saveState
};
