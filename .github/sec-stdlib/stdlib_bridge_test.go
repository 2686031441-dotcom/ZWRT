// SPDX-License-Identifier: MIT
package zx279133sec

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

func TestStdlibProviderContract(t *testing.T) {
	if stdlibRegistered.Load() { t.Skip("run this mock-provider fixture without physical SEC registration") }
	var calls atomic.Int64
	var fail atomic.Bool
	cipher.RegisterZXSECProvider(func(key []byte, fallback cipher.AEAD) (cipher.AEAD, error) {
		calls.Add(1)
		if fail.Load() { return nil, errors.New("fixture provider unavailable") }
		// Reconstruct from the key received through the bridge, so this also
		// checks key extraction against the original unmodified implementation.
		b, err := aes.NewCipher(key)
		if err != nil { return nil, err }
		return cipher.NewGCMWithoutZXSEC(b)
	})
	for _, keySize := range []int{16, 24, 32} {
		key := make([]byte, keySize)
		for i := range key { key[i] = byte(i*17 + keySize) }
		b, _ := aes.NewCipher(key)
		a, _ := cipher.NewGCM(b)
		sw, _ := cipher.NewGCMWithoutZXSEC(b)
		for i, size := range []int{0, 15, 255, 256, 511, 512, 513, 1400, 16384, 32768, 65537} {
			plain := bytes.Repeat([]byte{byte(i+1)}, size)
			nonce := make([]byte, 12)
			binary.BigEndian.PutUint64(nonce[4:], uint64(i+1))
			aad := []byte("standard-library bridge contract")
			want := sw.Seal(nil, nonce, plain, aad)
			got := a.Seal(nil, nonce, plain, aad)
			if !bytes.Equal(got, want) { t.Fatalf("ciphertext mismatch key=%d size=%d", keySize, size) }
			opened, err := a.Open(nil, nonce, got, aad)
			if err != nil || !bytes.Equal(opened, plain) { t.Fatalf("open mismatch key=%d size=%d", keySize, size) }
			if size >= 512 {
				bad := bytes.Clone(got); bad[len(bad)-1] ^= 1
				storage := bytes.Repeat([]byte{0xA5}, size)
				out, err := a.Open(storage[:0], nonce, bad, aad)
				if err == nil || out != nil || !bytes.Equal(storage, make([]byte, size)) { t.Fatal("authentication failure did not clear output") }
			}
			inplace := append(make([]byte, 0, len(plain)+16), plain...)
			sealed := a.Seal(inplace[:0], nonce, inplace, aad)
			opened, err = a.Open(sealed[:0], nonce, sealed, aad)
			if err != nil || !bytes.Equal(opened, plain) { t.Fatal("in-place roundtrip failed") }
		}
	}
	if calls.Load() != 3 { t.Fatalf("provider calls=%d; want one per eligible AEAD", calls.Load()) }
	b, _ := aes.NewCipher(make([]byte, 16))
	for _, a := range []cipher.AEAD{mustAEAD(cipher.NewGCMWithNonceSize(b, 8)), mustAEAD(cipher.NewGCMWithTagSize(b, 12))} {
		p := make([]byte, 1024); n := make([]byte, a.NonceSize())
		c := a.Seal(nil, n, p, nil)
		if _, err := a.Open(nil, n, c, nil); err != nil { t.Fatal(err) }
	}
	if calls.Load() != 3 { t.Fatal("non-standard parameters must keep the standard implementation") }
	fail.Store(true)
	a, _ := cipher.NewGCM(b)
	p := make([]byte, 1024); n := make([]byte, 12)
	c := a.Seal(nil, n, p, nil)
	if _, err := a.Open(nil, n, c, nil); err != nil { t.Fatal("unavailable-provider fallback failed") }
	fail.Store(false)
	shared, _ := cipher.NewGCM(b)
	var wg sync.WaitGroup
	var bad atomic.Bool
	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 32; i++ {
				n := make([]byte, 12)
				binary.BigEndian.PutUint64(n[4:], uint64(1+worker*32+i))
				c := shared.Seal(nil, n, p, nil)
				out, err := shared.Open(nil, n, c, nil)
				if err != nil || !bytes.Equal(out, p) { bad.Store(true) }
			}
		}(worker)
	}
	wg.Wait()
	if bad.Load() || calls.Load() != 5 { t.Fatalf("concurrent initialization failed; calls=%d", calls.Load()) }
	// Exercise the standard random-nonce API with a registered provider and
	// generic AES selected; preserve prefix handling and roundtrip behavior.
	random, err := cipher.NewGCMWithRandomNonce(b)
	if err != nil { t.Fatal(err) }
	ciphertext := random.Seal(nil, nil, p, nil)
	opened, err := random.Open(nil, nil, ciphertext, nil)
	if err != nil || !bytes.Equal(opened, p) || calls.Load() != 6 {
		t.Fatalf("copied standard nonce wrapper failed; calls=%d", calls.Load())
	}
}

func mustAEAD(a cipher.AEAD, err error) cipher.AEAD { if err != nil { panic(err) }; return a }
