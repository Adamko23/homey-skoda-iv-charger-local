'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const appDir = path.join(__dirname, '..');
const manifest = require('../app.json');
const ReconnectPolicy = require('../lib/reconnect-policy');
const {
  CHARGING_TIMELINE_CAPABILITIES,
  chargingTimelineCapability,
} = require('../lib/action-timeline');

test('manifest exposes local charging control and reconnect flows', () => {
  const driver = manifest.drivers.find(({ id }) => id === 'elli_gen1');
  assert.ok(driver);
  assert.equal(driver.class, 'evcharger');
  assert.equal(driver.capabilities[0], 'onoff');
  assert.ok(driver.capabilities.includes('evcharger_charging'));
  assert.ok(driver.capabilities.includes('eebus_connected'));

  const actionIds = manifest.flow.actions.map(({ id }) => id);
  assert.deepEqual(actionIds, ['start_charging', 'stop_charging', 'reconnect']);
});

test('charging actions map to source-specific device Timeline entries', () => {
  const driver = manifest.drivers.find(({ id }) => id === 'elli_gen1');
  assert.equal(CHARGING_TIMELINE_CAPABILITIES.length, 6);
  assert.equal(chargingTimelineCapability(true, 'homey_control'), 'wallbox_activity_allow_homey_control');
  assert.equal(chargingTimelineCapability(false, 'homey_flow'), 'wallbox_activity_block_homey_flow');
  assert.equal(chargingTimelineCapability(true, 'unsupported'), null);

  for (const capabilityId of CHARGING_TIMELINE_CAPABILITIES) {
    assert.ok(driver.capabilities.includes(capabilityId), capabilityId);
    assert.deepEqual(driver.capabilitiesOptions[capabilityId], { preventTag: true });
    assert.equal(manifest.capabilities[capabilityId].uiComponent, null);
    assert.equal(manifest.capabilities[capabilityId].insights, true);
  }
});

test('EEBUS connection changes have readable Timeline titles', () => {
  const capability = manifest.capabilities.eebus_connected;
  assert.equal(capability.insightsTitleTrue.en, 'EEBUS connection restored');
  assert.equal(capability.insightsTitleFalse.en, 'EEBUS connection lost');
});

test('Linux ARM64 helper is bundled and executable', () => {
  const helper = path.join(appDir, 'bin', 'eebus-helper-linux-arm64');
  const stat = fs.statSync(helper);
  const header = fs.readFileSync(helper, { encoding: null, flag: 'r' }).subarray(0, 4);
  assert.ok(stat.mode & 0o100);
  assert.deepEqual([...header], [0x7f, 0x45, 0x4c, 0x46]);
});

test('helper source is excluded from the Homey package, but the binary is not', () => {
  const ignore = fs.readFileSync(path.join(appDir, '.homeyignore'), 'utf8');
  assert.match(ignore, /^helper\/$/m);
  assert.doesNotMatch(ignore, /^bin\/$/m);
});

test('reconnect policy retries, restarts a stale helper, and resets after recovery', () => {
  const policy = new ReconnectPolicy({
    firstAttemptMs: 1000,
    maxRetryIntervalMs: 2000,
    helperRestartAfterMs: 5000,
    helperRestartCooldownMs: 10000,
  });

  assert.equal(policy.next(false, 0).action, 'none');
  assert.equal(policy.next(false, 999).action, 'none');
  assert.equal(policy.next(false, 1000).action, 'reconnect');
  assert.equal(policy.next(false, 3000).action, 'reconnect');
  assert.equal(policy.next(false, 5000).action, 'restart');

  const recovered = policy.next(true, 6000);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.disconnectedForMs, 6000);
  assert.equal(policy.next(false, 7000).action, 'none');
});
