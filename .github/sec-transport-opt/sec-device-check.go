package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sync"

	"zte/zx279133sec"
)

func main(){
	checks:=[]map[string]any{}
	for _, keyLen:=range []int{16,32}{
		key:=bytes.Repeat([]byte{0x51},keyLen)
		hw,err:=zx279133sec.NewAESGCM(key)
		if err!=nil{fmt.Fprintln(os.Stderr,err);os.Exit(2)}
		closer,ok:=hw.(io.Closer)
		if !ok{fmt.Fprintln(os.Stderr,"hardware device unavailable; software-only result is not a hardware pass");os.Exit(2)}
		b,_:=aes.NewCipher(key);sw,_:=cipher.NewGCM(b)
		for _, size:=range []int{511,512,1200,4096,16384}{
			payload:=bytes.Repeat([]byte{0x37},size)
			nonce:=make([]byte,12);nonce[10]=byte(keyLen);nonce[11]=byte(size/128)
			aad:=bytes.Repeat([]byte{0x29},20)
			want:=sw.Seal(nil,nonce,payload,aad)
			got:=hw.Seal(nil,nonce,payload,aad)
			if !bytes.Equal(got,want){fmt.Fprintf(os.Stderr,"device encrypt mismatch keylen=%d size=%d\n",keyLen,size);os.Exit(1)}
			opened,e:=hw.Open(got[:0],nonce,got,aad)
			if e!=nil||!bytes.Equal(opened,payload){fmt.Fprintf(os.Stderr,"device decrypt mismatch keylen=%d size=%d err=%v\n",keyLen,size,e);os.Exit(1)}
			checks=append(checks,map[string]any{"key_bytes":keyLen,"payload_bytes":size,"passed":true})
		}
		_ = closer.Close()
	}
	// Exercise concurrent leadership handoff on the real device while comparing
	// every ciphertext and recovered payload with the standard implementation.
	errorsCh:=make(chan error,4)
	var wg sync.WaitGroup
	for worker:=0;worker<4;worker++ {
		wg.Add(1)
		go func(worker int){
			defer wg.Done()
			key:=bytes.Repeat([]byte{byte(0x61+worker)},16)
			hw,err:=zx279133sec.NewAESGCM(key)
			if err!=nil {errorsCh<-err;return}
			closer,ok:=hw.(io.Closer)
			if !ok {errorsCh<-fmt.Errorf("concurrent hardware session unavailable");return}
			defer closer.Close()
			block,_:=aes.NewCipher(key);sw,_:=cipher.NewGCM(block)
			for i:=0;i<128;i++ {
				p:=bytes.Repeat([]byte{byte(i)},1350)
				nonce:=make([]byte,12);nonce[8]=byte(worker);nonce[10]=byte(i>>8);nonce[11]=byte(i)
				aad:=[]byte("parallel synthetic device fixture")
				want:=sw.Seal(nil,nonce,p,aad)
				got:=hw.Seal(nil,nonce,p,aad)
				if !bytes.Equal(got,want){errorsCh<-fmt.Errorf("concurrent ciphertext mismatch worker=%d index=%d",worker,i);return}
				plain,err:=hw.Open(got[:0],nonce,got,aad)
				if err!=nil||!bytes.Equal(plain,p){errorsCh<-fmt.Errorf("concurrent plaintext mismatch worker=%d index=%d",worker,i);return}
			}
		}(worker)
	}
	wg.Wait();close(errorsCh)
	for err:=range errorsCh {fmt.Fprintln(os.Stderr,err);os.Exit(1)}
	checks=append(checks,map[string]any{"parallel_workers":4,"operations_each_direction":512,"passed":true})
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"checks":checks,"dataplane":zx279133sec.SnapshotTelemetry()})
}
