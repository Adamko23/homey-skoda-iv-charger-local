'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

const DEFAULT_REQUEST_TIMEOUT_MS = 20000;
const START_TIMEOUT_MS = 45000;

class EebusBridge extends EventEmitter {
  constructor({ appDir, log = () => {}, error = () => {} }) {
    super();
    this.appDir = appDir;
    this.log = log;
    this.error = error;
    this.child = null;
    this.identity = null;
    this.pending = new Map();
    this.nextRequestId = 1;
    this.stopping = false;
    this.restartTimer = null;
    this.restartAttempt = 0;
    this.readyPromise = null;
    this.readyResolve = null;
    this.readyReject = null;
    this.restartPromise = null;
    this.manualRestartRequested = false;
  }

  async start() {
    if (this.child) return this.identity;
    this.stopping = false;
    this._spawn();
    return this._waitUntilReady();
  }

  _binaryPath() {
    const arch = process.arch === 'arm64' ? 'arm64' : process.arch;
    return path.join(this.appDir, 'bin', `eebus-helper-linux-${arch}`);
  }

  _spawn() {
    const binary = this._binaryPath();
    this.log(`Starting EEBUS helper ${binary}`);
    this.identity = null;

    this.readyPromise = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });

    this.child = spawn(binary, ['--state-dir', '/userdata/eebus'], {
      cwd: this.appDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    const lines = readline.createInterface({ input: this.child.stdout });
    lines.on('line', (line) => this._handleLine(line));

    this.child.stderr.on('data', (chunk) => {
      const message = chunk.toString('utf8').trim();
      if (message) this.log(`[eebus] ${message}`);
    });

    this.child.once('error', (err) => this._handleExit(err));
    this.child.once('exit', (code, signal) => {
      this._handleExit(new Error(`EEBUS helper exited with code ${code}, signal ${signal || 'none'}`));
    });
  }

  _waitUntilReady() {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('EEBUS helper did not become ready in time')), START_TIMEOUT_MS);
    });
    return Promise.race([this.readyPromise, timeout]).finally(() => clearTimeout(timer));
  }

  _handleLine(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      if (line.trim()) this.log(`[eebus] ${line.trim()}`);
      return;
    }

    if (message.type === 'ready') {
      this.identity = message.identity;
      this.restartAttempt = 0;
      this.readyResolve?.(this.identity);
      this.emit('ready', this.identity);
      return;
    }

    if (message.type === 'response' && message.id != null) {
      const pending = this.pending.get(String(message.id));
      if (!pending) return;
      this.pending.delete(String(message.id));
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error));
      else pending.resolve(message.result);
      return;
    }

    if (message.type === 'event' && message.event) {
      this.emit(message.event, message.data || {});
      return;
    }

    if (message.type === 'log') {
      this.log(`[eebus:${message.level || 'info'}] ${message.message || ''}`);
    }
  }

  _handleExit(error) {
    if (!this.child) return;
    this.child = null;
    this.readyReject?.(error);
    this.readyResolve = null;
    this.readyReject = null;

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.emit('helper_unavailable', { error: error.message });

    if (this.stopping) return;
    const manualRestart = this.manualRestartRequested;
    this.manualRestartRequested = false;
    if (!manualRestart) this.error('EEBUS helper stopped unexpectedly', error);
    const delay = manualRestart
      ? 250
      : Math.min(60000, 2000 * (2 ** Math.min(this.restartAttempt, 5)));
    this.restartAttempt += 1;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => this._spawn(), delay);
  }

  async request(method, params = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
    if (!this.child || !this.child.stdin.writable) {
      await this.start();
    }
    if (!this.identity) await this._waitUntilReady();

    const id = String(this.nextRequestId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`EEBUS request ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  discover() {
    return this.request('discover');
  }

  registerDevice({ ski, ip, maxCurrent = 16, desiredEnabled = false }) {
    return this.request('register', {
      ski,
      ip,
      max_current: maxCurrent,
      desired_enabled: desiredEnabled,
    }, 30000);
  }

  setCharging(enabled, maxCurrent = 16) {
    return this.request('set_charging', { enabled, max_current: maxCurrent }, 30000);
  }

  status() {
    return this.request('status');
  }

  reconnect() {
    return this.request('reconnect', {}, 30000);
  }

  async restart() {
    if (this.restartPromise) return this.restartPromise;

    this.restartPromise = new Promise((resolve, reject) => {
      let timer;
      const onReady = (identity) => {
        clearTimeout(timer);
        resolve(identity);
      };
      timer = setTimeout(() => {
        this.removeListener('ready', onReady);
        reject(new Error('EEBUS helper did not restart in time'));
      }, START_TIMEOUT_MS + 10000);
      this.once('ready', onReady);

      clearTimeout(this.restartTimer);
      this.restartTimer = null;
      this.manualRestartRequested = true;

      if (!this.child) {
        this.manualRestartRequested = false;
        this._spawn();
        return;
      }

      this.request('shutdown', {}, 5000).catch((error) => {
        this.log(`Graceful EEBUS helper restart failed: ${error.message}`);
        this.child?.kill('SIGTERM');
      });
    }).finally(() => {
      this.restartPromise = null;
    });

    return this.restartPromise;
  }

  unregisterDevice() {
    return this.request('unregister');
  }

  async stop() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (!this.child) return;
    try {
      await this.request('shutdown', {}, 5000);
    } catch {
      // The helper may exit before acknowledging shutdown.
    }
    this.child?.kill('SIGTERM');
    this.child = null;
  }
}

module.exports = EebusBridge;
