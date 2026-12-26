// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	sec "zte/zx279133sec"
)

func cpuNS() int64 {
	var r syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &r); err != nil { panic(err) }
	return r.Utime.Sec*1e9 + r.Utime.Usec*1e3 + r.Stime.Sec*1e9 + r.Stime.Usec*1e3
}

func correctness() {
	for _, n := range []int{16, 24, 32} {
		key := make([]byte, n); for i := range key { key[i] = byte(19*i+n) }
		b, _ := aes.NewCipher(key)
		a, _ := cipher.NewGCM(b)
		sw, _ := cipher.NewGCMWithoutZXSEC(b)
		for i, size := range []int{0, 255, 511, 512, 1400, 16384, 32768, 65537} {
			p := bytes.Repeat([]byte{byte(i+1)}, size)
			nonce := make([]byte, 12); binary.BigEndian.PutUint64(nonce[4:], uint64(i+1))
			aad := []byte("ZXSEC isolated standard-library probe")
			c := a.Seal(nil, nonce, p, aad)
			if !bytes.Equal(c, sw.Seal(nil, nonce, p, aad)) { panic("hardware ciphertext mismatch") }
			o, err := a.Open(nil, nonce, c, aad)
			if err != nil || !bytes.Equal(o, p) { panic("hardware plaintext mismatch") }
			if size >= 512 {
				c[len(c)-1] ^= 1
				out := bytes.Repeat([]byte{0xA5}, size)
				got, err := a.Open(out[:0], nonce, c, aad)
				if err == nil || got != nil || !bytes.Equal(out, make([]byte, size)) { panic("authentication output mismatch") }
			}
		}
	}
}

func benchmark(size, workers int, direction string) map[string]any {
	// Fixed work, fresh key/nonce namespace per independent case. The loop
	// allocates buffers once per worker and never reuses an encryption nonce.
	const rounds = 256
	var wg sync.WaitGroup
	var bad atomic.Bool
	startCPU, start := cpuNS(), time.Now()
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			key := make([]byte, 16)
			if _, err := rand.Read(key); err != nil { panic(err) }
			b, _ := aes.NewCipher(key)
			a, _ := cipher.NewGCM(b)
			sw, _ := cipher.NewGCMWithoutZXSEC(b)
			plain := bytes.Repeat([]byte{byte(worker+1)}, size)
			nonce := make([]byte, 12); aad := []byte("bounded benchmark")
			buf := make([]byte, 0, size+16)
			// A fixed valid record may be decrypted repeatedly. The encryption
			// benchmark uses a unique nonce on every iteration.
			ciphertext := sw.Seal(nil, nonce, plain, aad)
			for i := 0; i < rounds; i++ {
				if direction == "seal" {
					binary.BigEndian.PutUint64(nonce[4:], uint64(i+1))
					buf = a.Seal(buf[:0], nonce, plain, aad)
				} else {
					var err error
					buf, err = a.Open(buf[:0], nonce, ciphertext, aad)
					if err != nil || !bytes.Equal(buf, plain) { bad.Store(true) }
				}
			}
		}(worker)
	}
	wg.Wait()
	if bad.Load() { panic("benchmark integrity failure") }
	return map[string]any{"size":size,"workers":workers,"direction":direction,"operations":workers*rounds,"bytes":size*workers*rounds,"wall_ns":time.Since(start).Nanoseconds(),"cpu_ns":cpuNS()-startCPU}
}

func main() {
	enc := json.NewEncoder(os.Stdout)
	correctness()
	if os.Getenv("STDLIB_PROBE_QUICK") != "1" { for _, workers := range []int{1, 4} {
		for _, size := range []int{256, 512, 1400, 16384} {
			for _, direction := range []string{"seal", "open"} {
				_ = enc.Encode(benchmark(size, workers, direction))
			}
		}
	} }
	for i := 0; i < 6; i++ { runtime.GC(); time.Sleep(25*time.Millisecond) }
	if sec.SnapshotStdlibSEC().ActiveSessions != 0 { panic("standard-library sessions not reclaimed after bounded GC check") }
	h := sha256.Sum256([]byte("standard-library shared SDK probe passed"))
	_ = enc.Encode(map[string]any{"correctness":"passed","proof_sha256":hex.EncodeToString(h[:]),"stdlib":sec.SnapshotStdlibSEC(),"dataplane":sec.SnapshotTelemetry()})
	fmt.Fprintln(os.Stderr,"STDLIB_PROBE_COMPLETE")
}
