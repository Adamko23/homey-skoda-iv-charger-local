'use strict';

const Homey = require('homey');
const EebusBridge = require('./lib/eebus-bridge');

class SkodaIvChargerApp extends Homey.App {
  async onInit() {
    this._helperStarted = false;
    this._diagnosticLines = [];
    this._diagnosticFlushTimer = null;
    this._helperRestartPromise = null;
    this._lastStatusError = null;
    this.eebus = new EebusBridge({
      appDir: __dirname,
      log: (...args) => {
        this.log(...args);
        this._recordDiagnostic('log', args);
      },
      error: (...args) => {
        this.error(...args);
        this._recordDiagnostic('error', args);
      },
    });

    this.eebus.on('status', (status) => this._broadcastStatus(status));
    this.eebus.on('connection', (status) => this._broadcastStatus(status));
    this.eebus.on('helper_unavailable', ({ error }) => {
      this.homey.settings.set('eebus_last_error', error || 'EEBUS helper unavailable');
      this._broadcastStatus({ connected: false });
    });
    this.eebus.on('ready', (identity) => {
      this.homey.settings.set('eebus_ski', identity.ski);
      this.homey.settings.unset('eebus_last_error');
      if (this._helperStarted) this._reregisterDevices();
    });

    await this.eebus.start();
    this._helperStarted = true;
    this._registerFlowCards();
    this.log(`Skoda iV Charger Local initialized; Homey EEBUS SKI ${this.eebus.identity.ski}`);
  }

  _recordDiagnostic(level, args) {
    const message = args.map((arg) => {
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      if (typeof arg === 'string') return arg;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    }).join(' ');

    this._diagnosticLines.push({
      at: new Date().toISOString(),
      level,
      message,
    });
    this._diagnosticLines = this._diagnosticLines.slice(-120);

    if (this._diagnosticFlushTimer) return;
    this._diagnosticFlushTimer = this.homey.setTimeout(() => {
      this._diagnosticFlushTimer = null;
      this.homey.settings.set('eebus_diagnostics', this._diagnosticLines);
    }, 1000);
  }

  recordDiagnostic(level, ...args) {
    this._recordDiagnostic(level, args);
  }

  async restartEebusHelper(reason) {
    if (this._helperRestartPromise) return this._helperRestartPromise;
    this._recordDiagnostic('log', [`Restarting EEBUS helper: ${reason}`]);
    this._helperRestartPromise = this.eebus.restart()
      .finally(() => {
        this._helperRestartPromise = null;
      });
    return this._helperRestartPromise;
  }

  async _reregisterDevices() {
    try {
      const driver = this.homey.drivers.getDriver('elli_gen1');
      const results = await Promise.allSettled(
        driver.getDevices().map((device) => device.registerEebus()),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          this.error('Failed to restore a wallbox after helper restart', result.reason);
        }
      }
    } catch (error) {
      this.error('Failed to restore EEBUS devices after helper restart', error);
    }
  }

  _registerFlowCards() {
    this.homey.flow.getActionCard('start_charging').registerRunListener(async ({ device }) => {
      await device.setChargingAllowed(true, 'homey_flow');
      return true;
    });

    this.homey.flow.getActionCard('stop_charging').registerRunListener(async ({ device }) => {
      await device.setChargingAllowed(false, 'homey_flow');
      return true;
    });

    this.homey.flow.getActionCard('reconnect').registerRunListener(async ({ device }) => {
      await device.reconnectEebus();
      return true;
    });

    this.homey.flow.getConditionCard('is_eebus_connected').registerRunListener(async ({ device }) => {
      return device.getCapabilityValue('eebus_connected') === true;
    });
  }

  async _broadcastStatus(status) {
    try {
      if (status && typeof status.error === 'string' && status.error) {
        this.homey.settings.set('eebus_last_error', status.error);
        if (status.error !== this._lastStatusError) {
          this._lastStatusError = status.error;
          this._recordDiagnostic('error', [`EEBUS status: ${status.error}`]);
        }
      } else if (status?.connected === true) {
        this._lastStatusError = null;
        this.homey.settings.unset('eebus_last_error');
      }
      const driver = this.homey.drivers.getDriver('elli_gen1');
      for (const device of driver.getDevices()) {
        await device.applyEebusStatus(status);
      }
    } catch (error) {
      this.error('Failed to broadcast EEBUS status', error);
    }
  }

  async onUninit() {
    if (this._diagnosticFlushTimer) {
      this.homey.clearTimeout(this._diagnosticFlushTimer);
      this._diagnosticFlushTimer = null;
      this.homey.settings.set('eebus_diagnostics', this._diagnosticLines);
    }
    if (this.eebus) {
      await this.eebus.stop();
    }
  }
}

module.exports = SkodaIvChargerApp;
