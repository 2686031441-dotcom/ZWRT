//go:build !with_zxsec_slim

package handshake

import "crypto/cipher"

func newQUICGCM(block cipher.Block, _ []byte) (cipher.AEAD, error) {
	return cipher.NewGCM(block)
}
