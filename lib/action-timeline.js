'use strict';

const CHARGING_ACTION_SOURCES = [
  'homey_control',
  'homey_flow',
  'external',
];

const CHARGING_TIMELINE_CAPABILITIES = ['allow', 'block'].flatMap((action) => (
  CHARGING_ACTION_SOURCES.map((source) => `wallbox_activity_${action}_${source}`)
));

function chargingTimelineCapability(allowed, source) {
  if (!CHARGING_ACTION_SOURCES.includes(source)) return null;
  return `wallbox_activity_${allowed ? 'allow' : 'block'}_${source}`;
}

module.exports = {
  CHARGING_ACTION_SOURCES,
  CHARGING_TIMELINE_CAPABILITIES,
  chargingTimelineCapability,
};
