// SPDX-License-Identifier: MIT
package zx279133sec

import (
	"crypto/cipher"
	"io"
	"os"
	"sync/atomic"
)

// QUICSECEnabled follows the existing SEC capability detector by default.
// Explicit 0 disables it; explicit 1 also permits software-only test fixtures.
func QUICSECEnabled() bool {
	if DisabledByEnv() { return false }
	switch os.Getenv("SINGBOX_QUIC_SEC") {
	case "0": return false
	case "1": return true
	case "": return HardwareAESPreferred()
	default: return false
	}
}

type QUICSECTelemetry struct {
	Enabled bool `json:"enabled"`
	NewAEAD uint64 `json:"new_aead"`
	HardwareAEAD uint64 `json:"hardware_aead"`
	ActiveHardwareAEAD int64 `json:"active_hardware_aead"`
	ConstructorFallbacks uint64 `json:"constructor_fallbacks"`
	SealCalls uint64 `json:"seal_calls"`
	SealBytes uint64 `json:"seal_bytes"`
	OpenCalls uint64 `json:"open_calls"`
	OpenBytes uint64 `json:"open_bytes"`
	CloseCalls uint64 `json:"close_calls"`
}

var quicNewAEAD, quicHardwareAEAD, quicConstructorFallbacks atomic.Uint64
var quicSealCalls, quicSealBytes, quicOpenCalls, quicOpenBytes, quicCloseCalls atomic.Uint64
var quicActiveHardwareAEAD atomic.Int64

// These counters identify QUIC calls and session ownership. Actual hardware
// operations remain in the SDK dataplane counters; short records may use software.
func SnapshotQUICSEC() QUICSECTelemetry {
	return QUICSECTelemetry{
		Enabled: QUICSECEnabled(), NewAEAD: quicNewAEAD.Load(),
		HardwareAEAD: quicHardwareAEAD.Load(), ActiveHardwareAEAD: quicActiveHardwareAEAD.Load(),
		ConstructorFallbacks: quicConstructorFallbacks.Load(),
		SealCalls: quicSealCalls.Load(), SealBytes: quicSealBytes.Load(),
		OpenCalls: quicOpenCalls.Load(), OpenBytes: quicOpenBytes.Load(), CloseCalls: quicCloseCalls.Load(),
	}
}

func ResetQUICSEC() {
	quicNewAEAD.Store(0); quicHardwareAEAD.Store(0); quicConstructorFallbacks.Store(0)
	quicSealCalls.Store(0); quicSealBytes.Store(0); quicOpenCalls.Store(0); quicOpenBytes.Store(0); quicCloseCalls.Store(0)
}

func NewQUICSECAESGCM(key []byte) (cipher.AEAD, error) {
	quicNewAEAD.Add(1)
	a, err := FastNewAESGCM(key)
	if err != nil {
		quicConstructorFallbacks.Add(1)
		return nil, err
	}
	c, hw := a.(io.Closer)
	if hw { quicHardwareAEAD.Add(1); quicActiveHardwareAEAD.Add(1) }
	return &quicSECAEAD{AEAD: a, closer: c, hardware: hw}, nil
}

type quicSECAEAD struct {
	cipher.AEAD
	closer io.Closer
	hardware bool
	closed atomic.Bool
}

func (a *quicSECAEAD) Seal(dst, nonce, plaintext, aad []byte) []byte {
	quicSealCalls.Add(1); quicSealBytes.Add(uint64(len(plaintext)))
	return a.AEAD.Seal(dst, nonce, plaintext, aad)
}

func (a *quicSECAEAD) Open(dst, nonce, ciphertext, aad []byte) ([]byte, error) {
	quicOpenCalls.Add(1)
	if len(ciphertext) >= a.Overhead() { quicOpenBytes.Add(uint64(len(ciphertext)-a.Overhead())) }
	return a.AEAD.Open(dst, nonce, ciphertext, aad)
}

func (a *quicSECAEAD) Close() error {
	if !a.closed.CompareAndSwap(false, true) { return nil }
	quicCloseCalls.Add(1)
	if a.hardware { quicActiveHardwareAEAD.Add(-1) }
	if a.closer != nil { return a.closer.Close() }
	return nil
}
