# Third-party notices

The EEBUS helper imports portions of the open-source evcc project and its EEBUS dependencies.

- evcc: Copyright evcc contributors, MIT License, https://github.com/evcc-io/evcc
- eebus-go: Copyright enbility contributors, MIT License, https://github.com/enbility/eebus-go
- ship-go: Copyright enbility contributors, MIT License, https://github.com/enbility/ship-go
- spine-go: Copyright enbility contributors, MIT License, https://github.com/enbility/spine-go

The corresponding license texts and source are available from the linked repositories. The bundled helper does not include evcc sponsor-only charger components.

The build also applies evcc's historical Elli Gen1 ASN.1 boolean compatibility patch (evcc PR #4816 / release 0.105.1) to a temporary copy of the Go toolchain. The installed toolchain is not modified.
