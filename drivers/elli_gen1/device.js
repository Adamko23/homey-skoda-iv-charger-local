'use strict';

const Homey = require('homey');
const ReconnectPolicy = require('../../lib/reconnect-policy');
const {
  CHARGING_TIMELINE_CAPABILITIES,
  chargingTimelineCapability,
} = require('../../lib/action-timeline');

const SETTINGS_RESTART_KEYS = new Set(['wallbox_ski', 'wallbox_ip', 'max_current']);

function normalizeSki(value) {
  return String(value || '').replace(/[\s:]/g, '').toLowerCase();
}

class ElliGen1Device extends Homey.Device {
  async onInit() {
    this._deleted = false;
    this._pollTimer = null;
    this._pollInFlight = false;
    this._lastConnected = null;
    this._lastStatusError = null;
    this._chargingCommandInFlight = false;
    this._hasObservedChargingPermission = false;
    this._reconnectPolicy = new ReconnectPolicy();

    await this._ensureCapabilities();

    this.registerCapabilityListener('onoff', async (enabled) => {
      await this.setChargingAllowed(enabled, 'homey_control');
    });

    this.registerCapabilityListener('evcharger_charging', async (enabled) => {
      await this.setChargingAllowed(enabled, 'homey_control');
    });

    const storedDesiredEnabled = await this.getStoreValue('desired_enabled');
    const desiredEnabled = storedDesiredEnabled !== false;
    if (storedDesiredEnabled == null) await this.setStoreValue('desired_enabled', true);
    await this._syncChargingPermission(desiredEnabled);
    await this._safeSetCapability('eebus_control_state', desiredEnabled ? 'allowed' : 'blocked');
    await this._safeSetCapability('eebus_connected', false);

    await this.registerEebus();
    this._pollTimer = this.homey.setInterval(() => this._pollStatus(), 15000);
    await this._pollStatus();
  }

  async registerEebus() {
    const settings = this.getSettings();
    const ski = normalizeSki(settings.wallbox_ski);
    const ip = String(settings.wallbox_ip || '').trim();
    const maxCurrent = Number(settings.max_current || 16);
    const storedDesiredEnabled = await this.getStoreValue('desired_enabled');
    const desiredEnabled = storedDesiredEnabled !== false;

    if (!ski) {
      await this.setCapabilityValue('eebus_connected', false).catch(this.error);
      await this.setCapabilityValue('eebus_control_state', 'unknown').catch(this.error);
      await this.setUnavailable('Configure the wallbox SKI in Advanced Settings');
      return;
    }

    try {
      await this.homey.app.eebus.registerDevice({
        ski,
        ip,
        maxCurrent,
        desiredEnabled,
      });
      this._reconnectPolicy.reset();
      await this.setAvailable();
    } catch (error) {
      this.error('Failed to register wallbox with EEBUS helper', error);
      await this.setUnavailable(error.message);
    }
  }

  async setChargingAllowed(enabled, source = 'homey_control') {
    const allowed = enabled === true;
    await this.setStoreValue('desired_enabled', allowed);
    await this._syncChargingPermission(allowed);
    await this._safeSetCapability('eebus_control_state', allowed ? 'allowed' : 'blocked');

    this._chargingCommandInFlight = true;
    try {
      const result = await this.homey.app.eebus.setCharging(
        allowed,
        Number(this.getSetting('max_current') || 16),
      );
      await this.applyEebusStatus(result);
      await this._recordChargingTimelineActivity(allowed, source);
      this.homey.app.recordDiagnostic(
        'change',
        `Wallbox ${this.getName()}: charging ${allowed ? 'allowed' : 'blocked'} via ${source}`,
      );
    } finally {
      this._chargingCommandInFlight = false;
    }
  }

  async reconnectEebus() {
    const result = await this.homey.app.eebus.reconnect();
    await this.applyEebusStatus(result);
  }

  async _pollStatus() {
    if (this._deleted || this._pollInFlight) return;
    if (!normalizeSki(this.getSetting('wallbox_ski'))) return;
    this._pollInFlight = true;
    try {
      const status = await this.homey.app.eebus.status();
      await this.applyEebusStatus(status);
      await this._recoverConnectionIfNeeded(status);
      if (!this.getAvailable()) await this.setAvailable();
    } catch (error) {
      this.error('EEBUS status poll failed', error);
    } finally {
      this._pollInFlight = false;
    }
  }

  async applyEebusStatus(status = {}) {
    if (this._deleted) return;

    if (typeof status.error === 'string' && status.error) {
      if (status.error !== this._lastStatusError) {
        this._lastStatusError = status.error;
        this.homey.app.recordDiagnostic('error', `Wallbox ${this.getName()}: ${status.error}`);
      }
    } else if (status.connected === true) {
      this._lastStatusError = null;
    }

    if (typeof status.connected === 'boolean') {
      if (status.connected !== this._lastConnected) {
        if (status.connected) {
          this.homey.app.recordDiagnostic('log', `Wallbox ${this.getName()} connected over EEBUS`);
        } else if (this._lastConnected === true) {
          this.homey.app.recordDiagnostic('error', `Wallbox ${this.getName()} lost its EEBUS connection`);
        }
        this._lastConnected = status.connected;
      }
      await this._safeSetCapability('eebus_connected', status.connected);
    }
    if (typeof status.enabled === 'boolean') {
      const previousPermission = this.getCapabilityValue('onoff');
      const externallyChanged = this._hasObservedChargingPermission
        && !this._chargingCommandInFlight
        && typeof previousPermission === 'boolean'
        && previousPermission !== status.enabled;

      await this._syncChargingPermission(status.enabled);
      await this._safeSetCapability('eebus_control_state', status.enabled ? 'allowed' : 'blocked');
      if (externallyChanged) {
        await this._recordChargingTimelineActivity(status.enabled, 'external');
      }
      this._hasObservedChargingPermission = true;
    }
    if (typeof status.charging_state === 'string') {
      await this._safeSetCapability('evcharger_charging_state', status.charging_state);
    }
    if (Number.isFinite(status.power)) {
      await this._safeSetCapability('measure_power', Math.max(0, status.power));
    }
    if (Number.isFinite(status.energy)) {
      await this._safeSetCapability('meter_power', Math.max(0, status.energy));
    }
    if (Array.isArray(status.currents)) {
      const current = status.currents.reduce((max, value) => Math.max(max, Number(value) || 0), 0);
      await this._safeSetCapability('measure_current', current);
    }
  }

  async _recoverConnectionIfNeeded(status = {}) {
    const decision = this._reconnectPolicy.next(status.connected === true);
    if (decision.recovered) {
      this.homey.app.recordDiagnostic(
        'log',
        `Wallbox ${this.getName()} recovered after ${Math.round(decision.disconnectedForMs / 1000)}s`,
      );
      return;
    }

    if (decision.action === 'none') return;

    if (decision.action === 'restart') {
      await this.homey.app.restartEebusHelper(
        `${this.getName()} disconnected for ${Math.round(decision.disconnectedForMs / 1000)}s`,
      );
      return;
    }

    this.homey.app.recordDiagnostic(
      'log',
      `Reconnecting ${this.getName()} (attempt ${decision.attempts})`,
    );
    const result = await this.homey.app.eebus.reconnect();
    await this.applyEebusStatus(result);
  }

  async _safeSetCapability(capability, value) {
    if (!this.hasCapability(capability) || value == null) return;
    if (this.getCapabilityValue(capability) === value) return;
    await this.setCapabilityValue(capability, value).catch((error) => {
      this.error(`Failed to set ${capability}`, error);
    });
  }

  async _ensureCapabilities() {
    for (const capability of ['onoff', ...CHARGING_TIMELINE_CAPABILITIES]) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability);
      }
    }
  }

  async _syncChargingPermission(allowed) {
    await this._safeSetCapability('onoff', allowed);
    await this._safeSetCapability('evcharger_charging', allowed);
  }

  async _recordChargingTimelineActivity(allowed, source) {
    const capability = chargingTimelineCapability(allowed, source);
    if (!capability || !this.hasCapability(capability)) return;
    const current = this.getCapabilityValue(capability) === true;
    await this._safeSetCapability(capability, !current);
  }

  async onSettings({ changedKeys }) {
    if (changedKeys.some((key) => SETTINGS_RESTART_KEYS.has(key))) {
      await this.registerEebus();
      await this._pollStatus();
    }
  }

  async onDeleted() {
    this._deleted = true;
    if (this._pollTimer) this.homey.clearInterval(this._pollTimer);
    this._pollTimer = null;
    await this.homey.app.eebus.unregisterDevice().catch((error) => {
      this.error('Failed to unregister wallbox from EEBUS helper', error);
    });
  }
}

module.exports = ElliGen1Device;
