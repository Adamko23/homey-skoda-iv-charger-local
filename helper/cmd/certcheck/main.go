package main

import (
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"os"
)

const elliLegacyCertificate = `-----BEGIN CERTIFICATE-----
MIIBszCCAVmgAwIBAgIBATAKBggqhkjOPQQDAjA6MQ4wDAYDVQQDDAVFRUJVUzEb
MBkGA1UECgwSRVZCb3ggSW50ZWxsaWdlbmNlMQswCQYDVQQGEwJOTDAeFw0yNDA0
MTkxMTI1NTJaFw00NDA0MTQxMTI1NTJaMDoxDjAMBgNVBAMMBUVFQlVTMRswGQYD
VQQKDBJFVkJveCBJbnRlbGxpZ2VuY2UxCzAJBgNVBAYTAk5MMFkwEwYHKoZIzj0C
AQYIKoZIzj0DAQcDQgAERPtGqO76zquIh6uiOucj+s3+Fb/dpNCkl4+7GUzVVRJY
pLrtXWOqHz9EAQkq8171aoyOKJBQBQ/xiFfWrS2bbaNQME4wDAYDVR0TBAUwAwEB
ATAdBgNVHQ4EFgQUEGSGu/Ny6kIQ0Ki4JFaZhkkzgaQwHwYDVR0jBBgwFoAUEGSG
u/Ny6kIQ0Ki4JFaZhkkzgaQwCgYIKoZIzj0EAwIDSAAwRQIhAKRa2PH26ZbY+uvn
nHixFuV1Ushs99mBOFCHf0b3w4fPAiBy4dgSw3duapqd5lEHFcSTcrTMWAymPH58
hSFgrACfBw==
-----END CERTIFICATE-----`

func main() {
	block, _ := pem.Decode([]byte(elliLegacyCertificate))
	if block == nil {
		fmt.Fprintln(os.Stderr, "could not decode Elli compatibility certificate")
		os.Exit(1)
	}
	if _, err := x509.ParseCertificate(block.Bytes); err != nil {
		fmt.Fprintln(os.Stderr, "patched Go toolchain rejected Elli certificate:", err)
		os.Exit(1)
	}
}
