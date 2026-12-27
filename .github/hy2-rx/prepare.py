from pathlib import Path
import subprocess
q=Path("quic-local")
def edit(file, old, new):
    p=q/file
    s=p.read_text()
    assert s.count(old)==1,(file,old,s.count(old))
    p.write_text(s.replace(old,new))
edit("sys_conn_buffers.go","size, err := inspectReadBuffer(c)", """if rxLab { defer rxInspect(c) }
    size, err := inspectReadBuffer(c)""")
edit("connection.go","type Conn struct {","type Conn struct {\n rxControl rxWindow")
edit("connection.go","if c.receivedPackets.Len() >= protocol.MaxConnUnprocessedPackets {","""depth:=c.receivedPackets.Len()
    limit:=protocol.MaxConnUnprocessedPackets
    if rxLab && c.perspective==protocol.PerspectiveClient {
        limit=rxLimit
        if rxAdaptive {limit=c.rxControl.current()}
        if depth>=limit {rxDrops.Add(1)} else if uint64(depth+1)>rxPeak.Load(){rxMaximum(&rxPeak,uint64(depth+1))}
    }
    if depth>=limit {""")
edit("connection.go","c.receivedPackets.PushBack(p)\n\tc.receivedPacketMx.Unlock()", """c.receivedPackets.PushBack(p)
    c.receivedPacketMx.Unlock()
    // A pending wakeup or handlePackets' rearm covers a nonempty queue.
    if rxWake && depth>0 && c.perspective==protocol.PerspectiveClient {return}""")
edit("connection.go","p := c.receivedPackets.PopFront()\n\t\tc.receivedPacketMx.Unlock()", """p := c.receivedPackets.PopFront()
        if rxAdaptive && c.perspective==protocol.PerspectiveClient {
          c.rxControl.pops++
          if c.rxControl.pops%32==0 {
            age:=monotime.Now().Sub(p.rcvTime)
            if age>=0 { c.rxControl.feedback(c.receivedPackets.Len()+1,age,time.Now()) }
          }
        }
        c.receivedPacketMx.Unlock()""")
edit("connection.go","var datagramPayloadChecksum qlog.DatagramPayloadChecksum\n\t\tif c.qlogger != nil && wire.IsLongHeaderPacket(p.data[0]) {","""if rxLab && c.perspective==protocol.PerspectiveClient && rxCount.Add(1)%32==0 {
           delta:=monotime.Now().Sub(p.rcvTime).Microseconds()
           if delta>=0 {rxObserve(uint64(delta))}
        }
        var datagramPayloadChecksum qlog.DatagramPayloadChecksum
        if c.qlogger != nil && wire.IsLongHeaderPacket(p.data[0]) {""")
edit("connection.go","func (c *Conn) run() (err error) {","""func (c *Conn) run() (err error) {
    if rxPin && c.perspective==protocol.PerspectiveClient {defer rxLock()()}""")
edit("sys_conn_oob.go","c.messages = c.messages[:n]","""if rxLab {rxBatches.Add(1);rxPackets.Add(uint64(n))}
    c.messages = c.messages[:n]""")
(q/"rxlab_linux.go").write_text('''package quic
import (
 "fmt"
 "os"
 "runtime"
 "sync/atomic"
 "syscall"
 "time"
 "golang.org/x/sys/unix"
)
var rxLab=os.Getenv("ZX_RX_TEST")=="1"
var rxAdaptive=rxLab && os.Getenv("ZX_RX_ADAPT")=="1"
var rxGrow,rxShrink,rxHigh atomic.Uint64
// Serialized under receivedPacketMx. No queued data is removed when the limit falls.
type rxWindow struct{limit int; pops uint64; last,low time.Time}
func(w *rxWindow) current() int{if w.limit==0{return 256};return w.limit}
func(w *rxWindow) feedback(depth int,age time.Duration,now time.Time){
 limit:=w.current()
 if depth<limit/4 {if w.low.IsZero(){w.low=now}} else {w.low=time.Time{}}
 if !w.last.IsZero() && now.Sub(w.last)<8*time.Millisecond{return}
 if depth>=limit*3/4 && age<18*time.Millisecond && limit<rxLimit{
   w.limit=min(limit+128,rxLimit);w.last=now
   rxGrow.Add(1);rxMaximum(&rxHigh,uint64(w.limit))
 } else if limit>256 && now.Sub(w.last)>=40*time.Millisecond && (age>=40*time.Millisecond || (!w.low.IsZero() && now.Sub(w.low)>=200*time.Millisecond)){
    w.limit=max(limit-128,256);w.last=now;rxShrink.Add(1)
 }
}
var rxPin=rxLab && os.Getenv("ZX_RX_PIN")=="1"
var rxWake=rxLab && os.Getenv("ZX_RX_WAKE")=="1"
var rxLimit=rxBound(os.Getenv("ZX_RX_LIMIT"))
func rxBound(v string) int {
 switch v {case "512":return 512;case "1024":return 1024;case "2048":return 2048}
 return 256
}
var rxDrops,rxPeak,rxCount,rxBatches,rxPackets,rxN,rxTime,rxMax,rxLong,rxBuf,rxPinOK atomic.Uint64
func rxMaximum(a *atomic.Uint64,n uint64){for {v:=a.Load();if n<=v||a.CompareAndSwap(v,n){return}}}
func rxObserve(us uint64){rxN.Add(1);rxTime.Add(us);rxMaximum(&rxMax,us);if us>10000{rxLong.Add(1)}}
func rxInspect(c syscall.RawConn){
 size,err:=inspectReadBuffer(c)
 if err!=nil {return}
 if os.Getenv("ZX_RX_LARGE")=="1" && size<32<<20 {
   _=forceSetReceiveBuffer(c,16<<20)
   if n,e:=inspectReadBuffer(c);e==nil{size=n}
 }
 rxMaximum(&rxBuf,uint64(size))
}
func rxLock() func(){
 runtime.LockOSThread()
 var old,one unix.CPUSet
 one.Set(1)
 if unix.SchedGetaffinity(0,&old)!=nil || !old.IsSet(1) || unix.SchedSetaffinity(0,&one)!=nil {
    runtime.UnlockOSThread()
    return func(){}
 }
 rxPinOK.Add(1)
 return func(){if unix.SchedSetaffinity(0,&old)==nil {runtime.UnlockOSThread()}}
}
func init(){
 if !rxLab{return}
 go func(){for range time.Tick(500*time.Millisecond){
 if rxAdaptive {fmt.Fprintf(os.Stderr,"RXADAPT %d %d %d\\n",rxGrow.Load(),rxShrink.Load(),rxHigh.Load())}
 fmt.Fprintf(os.Stderr,"RXLAB %d %d %d %d %d %d %d %d %d %d %d %d\\n",rxBuf.Load(),rxLimit,rxDrops.Load(),rxPeak.Load(),rxCount.Load(),rxBatches.Load(),rxPackets.Load(),rxN.Load(),rxTime.Load(),rxMax.Load(),rxLong.Load(),rxPinOK.Load())
 }}()
}
''')
(q/"rxlab_linux_test.go").write_text('''package quic
import ("testing";"time")
func TestRXBoundsAdaptive(t *testing.T){
 old:=rxLimit;rxLimit=1024;defer func(){rxLimit=old}()
 var w rxWindow
 now:=time.Now()
 if w.current()!=256{t.Fatal("initial")}
 for range 12 {w.feedback(w.current(),time.Millisecond,now);now=now.Add(10*time.Millisecond)}
 if w.current()!=1024{t.Fatal("maximum")}
 for range 12 {w.feedback(1000,60*time.Millisecond,now);now=now.Add(50*time.Millisecond)}
 if w.current()!=256{t.Fatal("minimum")}
 w.feedback(230,time.Millisecond,now)
 w.feedback(12,time.Millisecond,now.Add(20*time.Millisecond))
 if w.current()!=384{t.Fatal("hysteresis")}
 w.feedback(3,time.Millisecond,now.Add(250*time.Millisecond))
 if w.current()!=256{t.Fatal("idle shrink")}
}
func TestRXBounds(t *testing.T){
 for k,v:=range map[string]int{"":256,"0":256,"-1":256,"8192":256,"512":512,"1024":1024,"2048":2048}{
 if rxBound(k)!=v{t.Fatal(k)}
 }
}
''')
subprocess.run(["gofmt","-w",*[str(q/p) for p in ["rxlab_linux.go","rxlab_linux_test.go","connection.go","sys_conn_buffers.go","sys_conn_oob.go"]]],check=True)
