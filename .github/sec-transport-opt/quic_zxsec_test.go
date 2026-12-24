//go:build with_zxsec_slim

package handshake

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/tls"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sagernet/quic-go/internal/monotime"
	"github.com/sagernet/quic-go/internal/protocol"
	"github.com/sagernet/quic-go/internal/utils"
	"zte/zx279133sec"
)

type secTestAEAD struct {
	cipher.AEAD
	onClose func()
	closed atomic.Bool
}

func (a *secTestAEAD) Close() error {
	if a.closed.CompareAndSwap(false, true) { a.onClose() }
	return nil
}

func installSECTestFactory(t *testing.T) (*int, *int) {
	t.Helper()
	t.Setenv("SINGBOX_QUIC_SEC", "1")
	made, live := 0, 0
	old := zx279133sec.NewAESGCMHook
	zx279133sec.NewAESGCMHook = func(key []byte) (cipher.AEAD, error) {
		b, err := aes.NewCipher(key); if err != nil { return nil, err }
		a, err := cipher.NewGCM(b); if err != nil { return nil, err }
		made++; live++
		return &secTestAEAD{AEAD:a, onClose:func(){live--}}, nil
	}
	t.Cleanup(func(){ zx279133sec.NewAESGCMHook = old; if live != 0 { t.Errorf("unreleased SEC sessions: %d", live) } })
	return &made, &live
}

func TestZXSECDefaultOffAndConstructorFallback(t *testing.T) {
	made, _ := installSECTestFactory(t)
	key, mask := make([]byte,16), make([]byte,12)
	t.Setenv("SINGBOX_QUIC_SEC", "0")
	a := aeadAESGCMTLS13(key, mask)
	if *made != 0 { t.Fatal("default-off path called hardware factory") }
	closeQUICCipher(a)
	t.Setenv("SINGBOX_QUIC_SEC", "1")
	a = aeadAESGCMTLS13(key, mask)
	if *made != 1 { t.Fatal("enabled path missed registered SEC factory") }
	closeQUICCipher(a)
	previous := zx279133sec.NewAESGCMHook
	zx279133sec.NewAESGCMHook = func([]byte)(cipher.AEAD,error){return nil, errors.New("simulated device unavailable")}
	a = aeadAESGCMTLS13(key, mask)
	ct := a.Seal(nil,make([]byte,8),[]byte("fallback"),nil)
	pt, err := a.Open(nil,make([]byte,8),ct,nil)
	if err != nil || string(pt)!="fallback" { t.Fatalf("software fallback failed: %v",err) }
	closeQUICCipher(a)
	zx279133sec.NewAESGCMHook = previous
}

func TestZXSECAutomaticCapabilityGate(t *testing.T) {
	made,_:=installSECTestFactory(t)
	t.Setenv("SINGBOX_QUIC_SEC", "")
	previous:=zx279133sec.HardwareAESPreferredHook
	t.Cleanup(func(){zx279133sec.HardwareAESPreferredHook=previous})
	zx279133sec.HardwareAESPreferredHook=func()bool{return false}
	a:=aeadAESGCMTLS13(make([]byte,16),make([]byte,12))
	if *made!=0 {t.Fatal("missing SEC capability should keep stock path")}
	closeQUICCipher(a)
	zx279133sec.HardwareAESPreferredHook=func()bool{return true}
	a=aeadAESGCMTLS13(make([]byte,16),make([]byte,12))
	if *made!=1 {t.Fatal("available SEC capability should select tracked factory")}
	closeQUICCipher(a)
	t.Setenv("SINGBOX_QUIC_SEC","0")
	a=aeadAESGCMTLS13(make([]byte,16),make([]byte,12))
	if *made!=1 {t.Fatal("explicit disable should override available hardware")}
	closeQUICCipher(a)
}

func TestZXSECQUICWireCompatibility(t *testing.T) {
	installSECTestFactory(t)
	for _, keyLen := range []int{16,32} {
		for _, size := range []int{0,63,511,512,1400,16384} {
			t.Run(fmt.Sprintf("key%d_payload%d",keyLen,size),func(t *testing.T){
				key:=bytes.Repeat([]byte{0x39},keyLen)
				mask:=bytes.Repeat([]byte{0x15},12)
				a:=aeadAESGCMTLS13(key,mask); defer closeQUICCipher(a)
				b,_:=aes.NewCipher(key); sw,_:=cipher.NewGCM(b)
				ref:=&xorNonceAEAD{aead:sw}; copy(ref.nonceMask[:],mask)
				msg:=bytes.Repeat([]byte{0x42},size); aad:=[]byte("quic-header-fixture")
				nonce:=[]byte{0,0,0,0,0,0,0,7}
				got:=a.Seal(nil,nonce,msg,aad); want:=ref.Seal(nil,nonce,msg,aad)
				if !bytes.Equal(got,want){t.Fatal("ciphertext differs from stock peer")}
				pt,err:=a.Open(got[:0],nonce,got,aad)
				if err!=nil || !bytes.Equal(pt,msg){t.Fatalf("in-place receive mismatch: %v",err)}
			})
		}
	}
}

func TestZXSECKeyRotationExpiryAndClose(t *testing.T) {
	made,live:=installSECTestFactory(t)
	a:=newUpdatableAEAD(utils.NewRTTStats(),nil,utils.DefaultLogger,protocol.Version1)
	suite:=getCipherSuite(tls.TLS_AES_128_GCM_SHA256)
	secret:=bytes.Repeat([]byte{0x27},32)
	a.SetReadKey(suite,secret); a.SetWriteKey(suite,secret)
	if *live!=4 {t.Fatalf("expected 4 current/next sessions, got %d",*live)}
	a.rollKeys()
	if *made!=6 || *live!=5 {t.Fatalf("rotation ownership made=%d live=%d",*made,*live)}
	now:=monotime.Now()
	a.prevRcvAEADExpiry=now.Add(-time.Second)
	ct:=a.rcvAEAD.Seal(nil,make([]byte,8),[]byte("packet"),nil)
	pt,err:=a.Open(nil,ct,now,0,a.keyPhase.Bit(),nil)
	if err!=nil || string(pt)!="packet" || *live!=4 {t.Fatalf("expiry/receive failed live=%d err=%v",*live,err)}
	_ = a.Close(); _ = a.Close()
	if *live!=0 {t.Fatalf("close retained %d sessions",*live)}
}

func TestZXSECHandshakeAndZeroRTTRelease(t *testing.T) {
	_,live:=installSECTestFactory(t)
	newCipher:=func()cipher.AEAD{return aeadAESGCMTLS13(make([]byte,16),make([]byte,12))}
	h:=&cryptoSetup{logger:utils.DefaultLogger,rttStats:utils.NewRTTStats(),aead:newUpdatableAEAD(utils.NewRTTStats(),nil,utils.DefaultLogger,protocol.Version1)}
	h.zeroRTTSealer=newLongHeaderSealer(newCipher(),nil)
	h.rejected0RTT()
	if *live!=0 {t.Fatal("rejected 0-RTT retained session")}
	h.handshakeOpener=newLongHeaderOpener(newCipher(),nil)
	h.handshakeSealer=newLongHeaderSealer(newCipher(),nil)
	h.SetHandshakeConfirmed()
	if *live!=0 {t.Fatal("confirmed handshake retained handshake sessions")}
	h.zeroRTTOpener=newLongHeaderOpener(newCipher(),nil)
	h.handshakeCompleteTime=time.Now().Add(-time.Hour)
	h.has1RTTOpener=true
	_,_=h.Get1RTTOpener()
	if *live!=0 {t.Fatal("expired 0-RTT retained session")}
	h.initialOpener=newLongHeaderOpener(newCipher(),nil)
	h.initialSealer=newLongHeaderSealer(newCipher(),nil)
	h.zeroRTTOpener=newLongHeaderOpener(newCipher(),nil)
	h.zeroRTTSealer=newLongHeaderSealer(newCipher(),nil)
	h.closeQUICSECResources(); h.closeQUICSECResources()
	if *live!=0 {t.Fatalf("connection cleanup retained %d sessions",*live)}
}
