package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"fmt"
	"io"
	"os"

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
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"checks":checks,"dataplane":zx279133sec.SnapshotTelemetry()})
}
