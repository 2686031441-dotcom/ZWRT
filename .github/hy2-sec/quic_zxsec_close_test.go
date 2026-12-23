//go:build with_zxsec_slim

package quic

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"math/big"
	"sync/atomic"
	"testing"
	"time"

	"zte/zx279133sec"
)

type closingTestAEAD struct {
	cipher.AEAD
	closed atomic.Bool
	live *atomic.Int64
}
func (a *closingTestAEAD) Close() error {
	if a.closed.CompareAndSwap(false,true) { a.live.Add(-1) }
	return nil
}

func TestZXSECConnectionCloseRetainsFinalPacketKeys(t *testing.T) {
	t.Setenv("SINGBOX_QUIC_SEC","1")
	var live, made atomic.Int64
	previous:=zx279133sec.NewAESGCMHook
	zx279133sec.NewAESGCMHook=func(key []byte)(cipher.AEAD,error){
		b,err:=aes.NewCipher(key);if err!=nil{return nil,err}
		a,err:=cipher.NewGCM(b);if err!=nil{return nil,err}
		live.Add(1);made.Add(1)
		return &closingTestAEAD{AEAD:a,live:&live},nil
	}
	t.Cleanup(func(){zx279133sec.NewAESGCMHook=previous})
	pub,key,err:=ed25519.GenerateKey(rand.Reader);if err!=nil{t.Fatal(err)}
	template:=&x509.Certificate{SerialNumber:big.NewInt(1),DNSNames:[]string{"localhost"},NotBefore:time.Now().Add(-time.Minute),NotAfter:time.Now().Add(time.Hour),KeyUsage:x509.KeyUsageDigitalSignature,ExtKeyUsage:[]x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der,err:=x509.CreateCertificate(rand.Reader,template,template,pub,key);if err!=nil{t.Fatal(err)}
	certificate:=tls.Certificate{Certificate:[][]byte{der},PrivateKey:key}
	pool:=x509.NewCertPool();parsed,err:=x509.ParseCertificate(der);if err!=nil{t.Fatal(err)};pool.AddCert(parsed)
	listener,err:=ListenAddr("127.0.0.1:0",&tls.Config{Certificates:[]tls.Certificate{certificate},NextProtos:[]string{"sec-close-test"}},nil)
	if err!=nil{t.Fatal(err)};defer listener.Close()
	for round:=0;round<4;round++ {
		ctx,cancel:=context.WithTimeout(context.Background(),5*time.Second)
		client,err:=DialAddr(ctx,listener.Addr().String(),&tls.Config{RootCAs:pool,ServerName:"localhost",NextProtos:[]string{"sec-close-test"}},nil)
		if err!=nil{cancel();t.Fatal(err)}
		server,err:=listener.Accept(ctx);if err!=nil{cancel();t.Fatal(err)}
		out,err:=client.OpenStreamSync(ctx);if err!=nil{cancel();t.Fatal(err)}
		payload:=bytes.Repeat([]byte{0x41},2048)
		if _,err=out.Write(payload);err!=nil{cancel();t.Fatal(err)}
		if err=out.Close();err!=nil{cancel();t.Fatal(err)}
		in,err:=server.AcceptStream(ctx);if err!=nil{cancel();t.Fatal(err)}
		got:=make([]byte,len(payload));total:=0
		for total<len(got){n,e:=in.Read(got[total:]);total+=n;if e!=nil&&total<len(got){cancel();t.Fatal(e)}}
		if !bytes.Equal(got,payload){cancel();t.Fatal("payload mismatch")}
		if round%2==0 { _=client.CloseWithError(0,"client close fixture") } else { _=server.CloseWithError(0,"server close fixture") }
		select{case <-client.Context().Done():case <-ctx.Done():cancel();t.Fatal("client close timeout")}
		select{case <-server.Context().Done():case <-ctx.Done():cancel();t.Fatal("server close timeout")}
		deadline:=time.Now().Add(time.Second)
		for live.Load()!=0&&time.Now().Before(deadline){time.Sleep(time.Millisecond)}
		if live.Load()!=0 {cancel();t.Fatalf("unreleased sessions after full close: %d",live.Load())}
		cancel()
	}
	if made.Load()==0 {t.Fatal("fixture did not negotiate the SEC-eligible AES-GCM path")}
}
