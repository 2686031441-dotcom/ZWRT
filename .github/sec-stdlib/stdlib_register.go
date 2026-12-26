// SPDX-License-Identifier: MIT
package zx279133sec

import (
	"bytes"
	"crypto/cipher"
	"io"
	"os"
	"runtime"
	"sync/atomic"
)

var stdlibRegistered atomic.Bool
var stdlibCalls, stdlibHardware, stdlibFallbacks atomic.Uint64
var stdlibActive atomic.Int64
var stdlibReleased atomic.Uint64

func stdlibCompatible() bool {
	if runtime.GOOS != "linux" || runtime.GOARCH != "arm64" { return false }
	if _, err := os.Stat(DevPath); err != nil { return false }
	for _, path := range []string{"/sys/firmware/devicetree/base/compatible", "/proc/device-tree/compatible"} {
		data, err := os.ReadFile(path)
		if err != nil { continue }
		for _, name := range bytes.Split(data, []byte{0}) {
			if string(name) == "zte,zx279133" || string(name) == "zte,zx279132" { return true }
		}
	}
	return false
}

func init() {
	// Protocol hooks are registered by an importing package after SDK init;
	// use the local platform/device gate rather than those not-yet-wired hooks.
	if os.Getenv("ZXSEC_STDLIB") == "0" || !stdlibCompatible() || DisabledByEnv() { return }
	cipher.RegisterZXSECProvider(func(key []byte, sw cipher.AEAD) (cipher.AEAD, error) {
		stdlibCalls.Add(1)
		if stdlibActive.Add(1) > 64 {
			stdlibActive.Add(-1); stdlibFallbacks.Add(1); return nil, ErrUnavailable
		}
		a, err := NewAESGCMWithSoftwareFallback(key, sw, 0)
		if err != nil { stdlibActive.Add(-1); stdlibFallbacks.Add(1); return nil, err }
		stdlibHardware.Add(1)
		owned := &stdlibOwnedAEAD{AEAD:a, closer:a.(io.Closer)}
		runtime.SetFinalizer(owned, (*stdlibOwnedAEAD).release)
		return owned, nil
	})
	stdlibRegistered.Store(true)
}

type stdlibOwnedAEAD struct {
	cipher.AEAD
	closer io.Closer
	closed atomic.Bool
}
func (a *stdlibOwnedAEAD) release() {
	if a.closed.CompareAndSwap(false, true) {
		_ = a.closer.Close(); stdlibActive.Add(-1); stdlibReleased.Add(1)
	}
}
func (a *stdlibOwnedAEAD) Seal(dst, nonce, p, aad []byte) []byte {
	defer runtime.KeepAlive(a)
	return a.AEAD.Seal(dst, nonce, p, aad)
}
func (a *stdlibOwnedAEAD) Open(dst, nonce, c, aad []byte) ([]byte, error) {
	defer runtime.KeepAlive(a)
	return a.AEAD.Open(dst, nonce, c, aad)
}

type StdlibSECTelemetry struct {
	Enabled bool `json:"enabled"`
	Constructors uint64 `json:"constructors"`
	HardwareAEAD uint64 `json:"hardware_aead"`
	ConstructorFallbacks uint64 `json:"constructor_fallbacks"`
	ActiveSessions int64 `json:"active_sessions"`
	ReleasedSessions uint64 `json:"released_sessions"`
}

func SnapshotStdlibSEC() StdlibSECTelemetry {
	return StdlibSECTelemetry{stdlibRegistered.Load(), stdlibCalls.Load(), stdlibHardware.Load(), stdlibFallbacks.Load(), stdlibActive.Load(), stdlibReleased.Load()}
}
