//go:build with_zxsec_slim

package handshake

import (
	"crypto/cipher"
	"zte/zx279133sec"
)

func newQUICGCM(block cipher.Block, key []byte) (cipher.AEAD, error) {
	if zx279133sec.QUICSECEnabled() {
		a, err := zx279133sec.NewQUICSECAESGCM(key)
		if err == nil && a != nil { return a, nil }
	}
	return cipher.NewGCM(block)
}
