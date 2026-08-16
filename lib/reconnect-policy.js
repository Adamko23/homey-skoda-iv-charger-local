'use strict';

class ReconnectPolicy {
  constructor({
    firstAttemptMs = 15000,
    maxRetryIntervalMs = 30000,
    helperRestartAfterMs = 180000,
    helperRestartCooldownMs = 600000,
  } = {}) {
    this.firstAttemptMs = firstAttemptMs;
    this.maxRetryIntervalMs = maxRetryIntervalMs;
    this.helperRestartAfterMs = helperRestartAfterMs;
    this.helperRestartCooldownMs = helperRestartCooldownMs;
    this.reset();
  }

  reset() {
    this.disconnectedSince = null;
    this.nextAttemptAt = null;
    this.attempts = 0;
    this.lastHelperRestartAt = null;
  }

  next(connected, now = Date.now()) {
    if (connected) {
      const disconnectedForMs = this.disconnectedSince == null
        ? 0
        : Math.max(0, now - this.disconnectedSince);
      const attempts = this.attempts;
      this.reset();
      return { action: 'none', recovered: disconnectedForMs > 0, disconnectedForMs, attempts };
    }

    if (this.disconnectedSince == null) {
      this.disconnectedSince = now;
      this.nextAttemptAt = now + this.firstAttemptMs;
      return { action: 'none', recovered: false, disconnectedForMs: 0, attempts: 0 };
    }

    const disconnectedForMs = Math.max(0, now - this.disconnectedSince);
    if (this.nextAttemptAt != null && now < this.nextAttemptAt) {
      return {
        action: 'none',
        recovered: false,
        disconnectedForMs,
        attempts: this.attempts,
      };
    }

    const helperRestartDue = disconnectedForMs >= this.helperRestartAfterMs
      && (this.lastHelperRestartAt == null
        || now - this.lastHelperRestartAt >= this.helperRestartCooldownMs);

    this.attempts += 1;
    const retryDelay = Math.min(
      this.maxRetryIntervalMs,
      this.firstAttemptMs * (2 ** Math.min(this.attempts - 1, 4)),
    );
    this.nextAttemptAt = now + retryDelay;

    if (helperRestartDue) {
      this.lastHelperRestartAt = now;
      return { action: 'restart', recovered: false, disconnectedForMs, attempts: this.attempts };
    }

    return { action: 'reconnect', recovered: false, disconnectedForMs, attempts: this.attempts };
  }
}

module.exports = ReconnectPolicy;
