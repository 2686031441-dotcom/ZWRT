package main

import (
 "os"
 bolt "github.com/metacubex/bbolt"
)
func main(){
 db,err:=bolt.Open(os.Args[1],0600,nil);if err!=nil{panic(err)};defer db.Close()
 err=db.Update(func(tx *bolt.Tx)error{
  b,e:=tx.CreateBucketIfNotExists([]byte("selected"));if e!=nil{return e}
  for _,g:=range []string{"LAB-FALLBACK","LAB-AUTO"}{if e=b.Put([]byte(g),[]byte("LAB-PROXY"));e!=nil{return e}}
  return nil
 });if err!=nil{panic(err)}
}
