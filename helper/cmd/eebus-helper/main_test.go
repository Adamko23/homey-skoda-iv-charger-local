package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizeSKI(t *testing.T) {
	got := normalizeSKI("AA:bb cc\nDD")
	if got != "aabbccdd" {
		t.Fatalf("normalizeSKI() = %q", got)
	}
}

func TestParams(t *testing.T) {
	params := map[string]any{
		"string": "value",
		"number": 12.5,
		"bool":   true,
	}
	if got := stringParam(params, "string"); got != "value" {
		t.Fatalf("stringParam() = %q", got)
	}
	if got := numberParam(params, "number", 16); got != 12.5 {
		t.Fatalf("numberParam() = %v", got)
	}
	if got := boolParam(params, "bool", false); !got {
		t.Fatal("boolParam() = false")
	}
}

func TestConfigPersistsIdentityWithoutPairingSecret(t *testing.T) {
	stateDir := t.TempDir()
	first, err := loadOrCreateConfig(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if first.Secret != "" {
		t.Fatal("pairing secret must be disabled")
	}
	if first.Certificate.Public == "" || first.Certificate.Private == "" || first.ShipID == "" {
		t.Fatal("generated EEBUS identity is incomplete")
	}

	second, err := loadOrCreateConfig(stateDir)
	if err != nil {
		t.Fatal(err)
	}
	if first.ShipID != second.ShipID || first.Certificate.Public != second.Certificate.Public {
		t.Fatal("EEBUS identity changed after reload")
	}

	info, err := os.Stat(filepath.Join(stateDir, "eebus-config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("EEBUS config permissions are too broad: %o", info.Mode().Perm())
	}
}
