'use strict';

const Homey = require('homey');

function normalizeSki(value) {
  return String(value || '').replace(/[\s:]/g, '').toLowerCase();
}

class ElliGen1Driver extends Homey.Driver {
  async onInit() {
    this.log('Elli Gen1 driver initialized');
  }

  async onPair(session) {
    session.setHandler('get_pairing_info', async () => {
      const identity = this.homey.app.eebus.identity;
      return {
        ski: identity.ski,
        qr: identity.qr || '',
      };
    });

    session.setHandler('list_devices', async () => {
      let services = [];
      try {
        services = await this.homey.app.eebus.discover();
      } catch (error) {
        this.error('EEBUS discovery failed', error);
      }

      const homeySki = this.homey.app.eebus.identity.ski;
      const devices = services
        .filter((service) => normalizeSki(service.ski) && normalizeSki(service.ski) !== normalizeSki(homeySki))
        .map((service) => ({
          name: service.name || `EEBUS wallbox (${service.ip || service.ski.slice(0, 8)})`,
          data: { id: `elli-${normalizeSki(service.ski)}` },
          settings: {
            homey_ski: homeySki,
            wallbox_ski: normalizeSki(service.ski),
            wallbox_ip: service.ip || '',
            max_current: 16,
          },
        }));

      if (devices.length > 0) return devices;

      return [{
        name: 'Skoda iV Charger Connect+ (manual setup)',
        data: { id: 'elli-manual' },
        settings: {
          homey_ski: homeySki,
          wallbox_ski: '',
          wallbox_ip: '',
          max_current: 16,
        },
      }];
    });
  }
}

module.exports = ElliGen1Driver;
