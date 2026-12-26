package zx279133sec

import (
	"crypto/aes"
	"crypto/cipher"
	"runtime"
	"sync"
	"testing"
)

var benchProviderOnce sync.Once

// This measures unused-path construction overhead with a registered provider.
// It performs no hardware operation and does not infer whole-proxy CPU savings.
func BenchmarkStdlibConstructorShort(b *testing.B) {
	benchProviderOnce.Do(func() {
		cipher.RegisterZXSECProvider(func(_ []byte, sw cipher.AEAD) (cipher.AEAD,error) { return sw,nil })
	})
	block, _ := aes.NewCipher(make([]byte,16))
	for _, n := range []int{0,128} {
		name:="empty"; if n==128 { name="128B" }
		b.Run(name,func(b *testing.B) {
			p:=make([]byte,n);nonce:=make([]byte,12);out:=make([]byte,0,n+16)
			b.ReportAllocs()
			b.ResetTimer()
			for i:=0;i<b.N;i++ {
				a,err:=cipher.NewGCM(block);if err!=nil {b.Fatal(err)}
				out=a.Seal(out[:0],nonce,p,nil)
				runtime.KeepAlive(a)
			}
			runtime.KeepAlive(out)
		})
	}
}
