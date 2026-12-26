// SPDX-License-Identifier: MIT
package zx279133sec

import (
	"crypto/cipher"
	"os"
	"sync/atomic"
)

var stdlibRegistered atomic.Bool
var stdlibCalls, stdlibHardware, stdlibFallbacks atomic.Uint64

func init() {
	if os.Getenv("ZXSEC_STDLIB") == "0" || !HardwareAESPreferred() || DisabledByEnv() { return }
	cipher.RegisterZXSECProvider(func(key []byte, sw cipher.AEAD) (cipher.AEAD, error) {
		stdlibCalls.Add(1)
		a, err := NewAESGCMWithSoftwareFallback(key, sw, 0)
		if err != nil { stdlibFallbacks.Add(1); return nil, err }
		stdlibHardware.Add(1)
		return a, nil
	})
	stdlibRegistered.Store(true)
}

type StdlibSECTelemetry struct {
	Enabled bool `json:"enabled"`
	Constructors uint64 `json:"constructors"`
	HardwareAEAD uint64 `json:"hardware_aead"`
	ConstructorFallbacks uint64 `json:"constructor_fallbacks"`
}

func SnapshotStdlibSEC() StdlibSECTelemetry {
	return StdlibSECTelemetry{stdlibRegistered.Load(), stdlibCalls.Load(), stdlibHardware.Load(), stdlibFallbacks.Load()}
}
