# Škoda iV Charger Local for Homey Pro

Community Homey Pro app for direct local EEBUS control of first-generation Elli-based wallboxes. The EEBUS controller runs on Homey itself, so no evcc server, Raspberry Pi, NAS, or cloud API is required.

> This project is not affiliated with or endorsed by Škoda Auto, Elli, Volkswagen Group, evcc, or Athom. Charging equipment must be installed and configured by qualified personnel. This app changes an EEBUS charging-current limit; it does not electrically isolate the wallbox.

## Supported wallbox

Primary target and tested configuration:

- Škoda iV Charger Connect
- Škoda iV Charger Connect+

The following first-generation Elli platform variants may use the same EEBUS interface, but should be treated as unverified unless confirmed with the specific firmware:

- Volkswagen ID. Charger Connect / Pro
- Elli Charger Connect / Pro
- equivalent first-generation Audi and Cupra branded variants

Newer Elli Charger 2 models and wallboxes without EEBUS/HEMS support are not covered by this app.

## Requirements

- Homey Pro 2023 / ARM64 with Homey OS 12.4.5 or newer
- Wallbox firmware exposing EEBUS Energy Management / HEMS
- Homey and wallbox reachable on the same local network
- Access to the wallbox Configuration Manager to approve Homey's EEBUS SKI
- For Wi-Fi operation, a DHCP reservation for the wallbox is strongly recommended

An Ethernet connection to the wallbox is not required; local Wi-Fi is supported.

## Features

- Persistent EEBUS identity and SHIP pairing
- mDNS discovery with optional fixed wallbox IP
- Native on/off button on the device tile: lit means charging is allowed, dim means charging is blocked
- Allow or block charging from the device controls and Homey Flows
- Persistent desired charging permission, reapplied after reconnects
- Automatic EEBUS reconnect and helper restart after network or power interruptions
- EEBUS connection and charging-permission status
- Charging state, power, current, and charged energy when exposed by the Gen1 firmware
- Local diagnostic status, change history, and technical log
- Device Timeline entries distinguish Homey device control, Homey Flow, and external wallbox-side permission changes
- Compatibility with the legacy Elli certificate encoding ASN.1 boolean TRUE as `0x01`

## Charging control

**Allow charging** sets the configured EEBUS current limit. **Block charging** sets the EEBUS current limit to zero. The small power button on the Homey tile controls this permission directly; it does not cut mains power to the wallbox. The existing Start/Stop charging actions and the app's explicit Allow/Block Flow cards remain supported.

If the Elli/Škoda app also has solar forecast or price-optimized charging enabled, its schedules may add their own restrictions. Disable those schedules when Homey should be the only charging controller.

## Pairing

1. Add **Škoda iV Charger Connect/Connect+** in Homey.
2. Copy the Homey EEBUS SKI shown by the pairing screen.
3. Open the wallbox Configuration Manager.
4. In **Energy Management / EEBUS / HEMS**, approve the Homey service.
5. Return to Homey and select the discovered wallbox.
6. If discovery is unreliable over Wi-Fi, enter the reserved wallbox IP and its 40-character SKI in Advanced Settings.

Approval in the wallbox is mandatory. A network connection alone is not an established EEBUS control session.

## Installation from source

The Linux ARM64 helper is intentionally not committed as a binary. Build it from the included Go source before validating or installing the app.

```sh
git clone https://github.com/Adamko23/homey-skoda-iv-charger-local.git
cd homey-skoda-iv-charger-local
npm install
npm run build:helper
npm test
homey app install
```

The helper build requires Go 1.26.3, a POSIX shell, `patch`, and network access for Go modules. The build uses a temporary copy of the Go toolchain and does not modify the installed toolchain.

## Known Gen1 limitations

- Some firmware versions expose EEBUS before all charging-control scenarios are ready. The app retries and reapplies the requested state.
- Measurement fields may remain zero or unavailable when the wallbox firmware does not expose them through EEBUS.
- A successful Wi-Fi connection does not by itself mean that SHIP pairing or the EEBUS control scenario is established.

## Development

```sh
npm run build:helper
npm test
homey app validate --level debug
```

The helper uses the open-source EEBUS implementation used by evcc. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for dependency and compatibility-patch details.

## Privacy and local data

Control traffic stays on the local network. Homey stores its generated EEBUS identity, the approved wallbox SKI, desired charging permission, and local diagnostic history in app/device storage. Do not publish exported userdata or diagnostic reports containing your local addresses or identifiers.
