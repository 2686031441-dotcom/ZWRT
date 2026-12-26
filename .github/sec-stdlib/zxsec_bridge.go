// SPDX-License-Identifier: BSD-3-Clause
// Candidate-only bridge. The provider owns hardware and fallback policy.
package gcm

import (
	"crypto/internal/fips140"
	"crypto/internal/fips140/aes"
	"encoding/binary"
	"sync/atomic"
)

type ZXSECAEAD interface {
	NonceSize() int
	Overhead() int
	Seal([]byte, []byte, []byte, []byte) []byte
	Open([]byte, []byte, []byte, []byte) ([]byte, error)
}

type zxProvider struct { new func([]byte, ZXSECAEAD) (ZXSECAEAD, error) }
var zxProviderSlot atomic.Pointer[zxProvider]

// RegisterZXSECProvider is called once at application initialization.
func RegisterZXSECProvider(f func([]byte, ZXSECAEAD) (ZXSECAEAD, error)) {
	if f == nil || !zxProviderSlot.CompareAndSwap(nil, &zxProvider{new: f}) {
		panic("gcm: invalid or duplicate ZXSEC provider")
	}
}

type zxSecState struct {
	aead ZXSECAEAD
}

func (g *GCM) zxSecForPayload(n int) *zxSecState {
	if n < 512 || g.zxsecBypass || zxProviderSlot.Load() == nil || fips140.Enabled || g.nonceSize != 12 || g.tagSize != 16 {
		return nil
	}
	g.zxsecOnce.Do(func() { g.zxsec = newZXSecState(g) })
	return g.zxsec
}

func newZXSecState(g *GCM) *zxSecState {
	p := zxProviderSlot.Load()
	if p == nil || fips140.Enabled || g.zxsecBypass || g.nonceSize != 12 || g.tagSize != 16 {
		return nil
	}
	ks := aes.EncryptionKeySchedule(&g.cipher)
	n := (len(ks)/4 - 7) * 4
	if n != 16 && n != 24 && n != 32 { return nil }
	key := make([]byte, n)
	defer clear(key)
	for i := 0; i < n/4; i++ { binary.BigEndian.PutUint32(key[i*4:], ks[i]) }
	// Construct the genuine software object without copying synchronization
	// state from the live GCM. No fallback object exists for short-only users.
	sw := &GCM{cipher: g.cipher, nonceSize: g.nonceSize, tagSize: g.tagSize,
		gcmPlatformData: g.gcmPlatformData, zxsecBypass: true}
	a, err := p.new(key, sw)
	if err != nil || a == nil { return nil }
	return &zxSecState{aead: a}
}

func (s *zxSecState) crypt(out, nonce, src, aad []byte, decrypt bool) (handled, valid bool) {
	if decrypt {
		v, err := s.aead.Open(out[:0], nonce, src, aad)
		if err != nil { return true, false }
		if len(v) != len(out) { panic("gcm: ZXSEC provider returned invalid length") }
		if &out[0] != &v[0] { copy(out, v) }
	} else {
		v := s.aead.Seal(out[:0], nonce, src, aad)
		if len(v) != len(out) { panic("gcm: ZXSEC provider returned invalid length") }
		if &out[0] != &v[0] { copy(out, v) }
	}
	return true, true
}

// NewWithoutZXSEC is the provider's explicit, non-recursive fallback entrance.
func NewWithoutZXSEC(cipher *aes.Block, nonceSize, tagSize int) (*GCM, error) {
	return newGCM(&GCM{zxsecBypass: true}, cipher, nonceSize, tagSize)
}
