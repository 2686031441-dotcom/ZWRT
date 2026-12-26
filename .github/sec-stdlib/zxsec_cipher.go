// SPDX-License-Identifier: BSD-3-Clause
// Application-local experimental APIs; not changes to a shared Go install.
package cipher

import (
	"crypto/internal/fips140/aes"
	"crypto/internal/fips140/aes/gcm"
	"crypto/internal/fips140only"
	"errors"
)

func RegisterZXSECProvider(f func([]byte, AEAD) (AEAD, error)) {
	if f == nil { panic("cipher: nil ZXSEC provider") }
	gcm.RegisterZXSECProvider(func(key []byte, sw gcm.ZXSECAEAD) (gcm.ZXSECAEAD, error) {
		return f(key, sw)
	})
}

func NewGCMWithoutZXSEC(block Block) (AEAD, error) {
	if fips140only.Enforced() {
		return nil, errors.New("crypto/cipher: arbitrary IVs not allowed in FIPS 140-only mode")
	}
	c, ok := block.(*aes.Block)
	if !ok { return newGCMFallback(block, gcmStandardNonceSize, gcmTagSize) }
	g, err := gcm.NewWithoutZXSEC(c, gcmStandardNonceSize, gcmTagSize)
	if err != nil { return nil, err }
	return g, nil
}
