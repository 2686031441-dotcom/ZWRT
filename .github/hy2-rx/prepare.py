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
edit("connection.go","type Conn struct {","type Conn struct {\n rxControl rxWindow\n rxStaged int")
edit("connection.go","if c.receivedPackets.Len() >= protocol.MaxConnUnprocessedPackets {","""depth:=c.receivedPackets.Len()
    limit:=protocol.MaxConnUnprocessedPackets
    if rxLab && c.perspective==protocol.PerspectiveClient {
        limit=rxLimit
        if rxAdaptive {limit=c.rxControl.current()}
        depth+=c.rxStaged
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
# Drain in short ordered groups only after handshake, retaining original ACK budget.
src=(q/"connection.go").read_text()
start=src.index("func (c *Conn) handlePackets()")
end=src.index("func (c *Conn) handleOnePacket",start)
part=src[start:end]
body=part[part.index("if rxLab && c.perspective"):part.index("c.receivedPacketMx.Lock()",part.index("processed, err := c.handleOnePacket"))]
assert body.count("return false, err")==1 and "rxObserve" in body
body=body.replace("return false, err","""for j:=i+1;j<n;j++ {buf[j].buffer.Decrement();buf[j].buffer.MaybeRelease()}
 c.receivedPacketMx.Lock();c.rxStaged=0;c.receivedPacketMx.Unlock()
 return false,err""")
bulk="""func(c *Conn) rxDrainPackets()(wasProcessed bool, _ error){
 var buf [8]receivedPacket
 left:=maxPacketsToProcess
 c.receivedPacketMx.Lock()
 for left>0 && !c.receivedPackets.Empty(){
    n:=min(left,len(buf),c.receivedPackets.Len())
    depth:=c.receivedPackets.Len()
    for i:=0;i<n;i++ {buf[i]=c.receivedPackets.PopFront()}
    c.rxStaged=n-1
    if rxAdaptive{
      c.rxControl.pops+=uint64(n)
      if c.rxControl.pops%32<uint64(n){
        age:=monotime.Now().Sub(buf[0].rcvTime)
        if age>=0{c.rxControl.feedback(depth,age,time.Now())}
      }
    }
    c.receivedPacketMx.Unlock()
    rxTurns.Add(1);rxDequeued.Add(uint64(n))
    for i:=0;i<n;i++ {
      p:=buf[i]
      """+body+"""
    }
    left-=n
    c.receivedPacketMx.Lock()
    c.rxStaged=0
 }
 more:=!c.receivedPackets.Empty()
 c.receivedPacketMx.Unlock()
 if more {select{case c.notifyReceivedPacket<-struct{}{}:default:}}
 return wasProcessed,nil
}
"""
part=part.replace("c.receivedPacketMx.Lock()","if rxDrain && c.perspective==protocol.PerspectiveClient && c.handshakeComplete{return c.rxDrainPackets()}\n c.receivedPacketMx.Lock()",1)
(q/"connection.go").write_text(src[:start]+part+bulk+src[end:])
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
func(w *rxWindow) current() int{if w.limit==0{if rxBurst{return min(1024,rxLimit)};if rxWide{return min(512,rxLimit)};return 256};return w.limit}
func(w *rxWindow) feedback(depth int,age time.Duration,now time.Time){
 if rxBurst {w.burstFeedback(depth,age,now);return}
 if rxWide {w.wideFeedback(depth,age,now);return}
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
var rxBurst=rxLab && os.Getenv("ZX_RX_BURST")=="1"
var rxWide=rxLab && os.Getenv("ZX_RX_WIDE")=="1"
var rxDrain=rxLab && os.Getenv("ZX_RX_DRAIN")=="1"
var rxTurns,rxDequeued atomic.Uint64
// Leave enough headroom for a burst without repeatedly shrinking during a busy transfer.
// At most one doubling per 80 ms. Require sustained pressure before reducing the cap.
func(w *rxWindow) burstFeedback(depth int, age time.Duration, now time.Time) {
 floor:=min(rxLimit,1024)
 limit:=w.current()
 if depth<=limit/8 || age>=55*time.Millisecond {
   if w.low.IsZero(){w.low=now}
   if limit>floor && now.Sub(w.low)>=300*time.Millisecond && now.Sub(w.last)>=400*time.Millisecond {
     w.limit=max(floor,limit/2); w.last=now; w.low=time.Time{};rxShrink.Add(1)
   }
   return
 }
 w.low=time.Time{}
 if limit<rxLimit && depth*2>=limit && age<30*time.Millisecond && (w.last.IsZero()||now.Sub(w.last)>=80*time.Millisecond) {
    w.limit=min(limit*2,rxLimit);w.last=now;rxGrow.Add(1);rxMaximum(&rxHigh,uint64(w.limit))
 }
}
func(w *rxWindow) wideFeedback(depth int,age time.Duration,now time.Time){
 floor:=min(rxLimit,512)
 limit:=w.current()
 if depth<limit/4 || age>=45*time.Millisecond {
   if w.low.IsZero(){w.low=now}
   if limit>floor && now.Sub(w.low)>=150*time.Millisecond && now.Sub(w.last)>=250*time.Millisecond{
      w.limit=max(limit/2,floor);w.last=now;w.low=time.Time{};rxShrink.Add(1)
   }
   return
 }
 w.low=time.Time{}
 if depth>=limit*3/4 && age<24*time.Millisecond && limit<rxLimit && (w.last.IsZero() || now.Sub(w.last)>=20*time.Millisecond){
    w.limit=min(limit*2,rxLimit);w.last=now;rxGrow.Add(1);rxMaximum(&rxHigh,uint64(w.limit))
 }
}
var rxPin=rxLab && os.Getenv("ZX_RX_PIN")=="1"
var rxWake=rxLab && os.Getenv("ZX_RX_WAKE")=="1"
var rxLimit=rxBound(os.Getenv("ZX_RX_LIMIT"))
func rxBound(v string) int {
 switch v {case "512":return 512;case "1024":return 1024;case "2048":return 2048;case "4096":return 4096}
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
 if rxDrain {fmt.Fprintf(os.Stderr,"RXDRAIN %d %d\\n",rxTurns.Load(),rxDequeued.Load())}
 if rxAdaptive {fmt.Fprintf(os.Stderr,"RXADAPT %d %d %d\\n",rxGrow.Load(),rxShrink.Load(),rxHigh.Load())}
 fmt.Fprintf(os.Stderr,"RXLAB %d %d %d %d %d %d %d %d %d %d %d %d\\n",rxBuf.Load(),rxLimit,rxDrops.Load(),rxPeak.Load(),rxCount.Load(),rxBatches.Load(),rxPackets.Load(),rxN.Load(),rxTime.Load(),rxMax.Load(),rxLong.Load(),rxPinOK.Load())
 }}()
}
''')
(q/"rxlab_linux_test.go").write_text('''package quic
import ("testing";"time")
func TestRXBoundsBurst(t *testing.T){
 old,burst:=rxLimit,rxBurst;rxLimit=4096;rxBurst=true;defer func(){rxLimit=old;rxBurst=burst}()
 var w rxWindow
 now:=time.Now()
 if w.current()!=1024{t.Fatal("floor")}
 w.feedback(600,time.Millisecond,now)
 w.feedback(1500,time.Millisecond,now.Add(10*time.Millisecond))
 if w.current()!=2048{t.Fatal("cooldown")}
 w.feedback(1500,time.Millisecond,now.Add(100*time.Millisecond))
 if w.current()!=4096{t.Fatal("ceiling")}
 for range 40{now=now.Add(50*time.Millisecond);w.feedback(3000,time.Second,now)}
 if w.current()!=1024{t.Fatal("congestion")}
}
func TestRXBoundsWide(t *testing.T){
 old,wide:=rxLimit,rxWide;rxLimit=rxBound("4096");rxWide=true;defer func(){rxLimit=old;rxWide=wide}()
 var w rxWindow;now:=time.Now()
 if w.current()!=512{t.Fatal("initial")}
 for range 9 {w.feedback(w.current(),time.Millisecond,now);now=now.Add(25*time.Millisecond)}
 if w.current()!=4096{t.Fatal("maximum")}
 for range 5 {w.feedback(4000,time.Second,now);now=now.Add(20*time.Millisecond)}
 if w.current()!=4096{t.Fatal("short burst")}
 for range 60 {w.feedback(4000,time.Second,now);now=now.Add(20*time.Millisecond)}
 if w.current()!=512{t.Fatal("floor")}
 for range 100 {w.feedback(500,time.Second,now);now=now.Add(30*time.Millisecond)}
 if w.current()!=512{t.Fatal("high delay growth")}
}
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

# A single workspace is only touched by the current leader. Complete all
# callback and workspace access before handing ownership to the next leader.
sdk=Path("core/third_party/go-zx279133-sec")
p=sdk/"batch_coalescer.go"
s=p.read_text()
s=s.replace("type batchCoalescer struct {","type batchCoalescer struct {\n lane *batchWorkspace")
s=s.replace("return &batchCoalescer{","var lane *batchWorkspace\n if os.Getenv(\"ZX_SEC_LANE\")==\"1\" {lane=new(batchWorkspace)}\n return &batchCoalescer{lane:lane,")
s=s.replace("var workspace *batchWorkspace","if c.lane!=nil {return c.laneSubmit(firstOp,selfReq)}\n var workspace *batchWorkspace")
s+="""
func(c *batchCoalescer) laneSubmit(first *Op, self *batchReq) error {
 w:=c.lane
 w.ops[0]=*first
 n:=1
 if self!=nil {
   c.mu.Lock()
   added:=min(c.maxBatch-1,len(c.pending))
   for _,r:=range c.pending[:added] {w.ops[n]=r.op;w.reqs[n]=r;n++}
   if added>0{
     left:=copy(c.pending,c.pending[added:])
     clear(c.pending[left:]);c.pending=c.pending[:left]
   }
   c.mu.Unlock()
 }
 _,err:=c.submitFn(w.ops[:n:n])
 sdkStats.batch.recordSubmit(n)
 *first=w.ops[0]
 for i:=1;i<n;i++ {
   r:=w.reqs[i]
   r.op=w.ops[i];r.err=err
   r.done<-struct{}{}
 }
 clear(w.ops[:n]);clear(w.reqs[:n])
 c.mu.Lock()
 if len(c.pending)==0{
   c.inflight=false
   c.mu.Unlock()
 }else{
   next:=c.pending[0]
   left:=copy(c.pending,c.pending[1:])
   c.pending[left]=nil;c.pending=c.pending[:left]
   next.becomeLeader=true
   c.mu.Unlock()
   next.done<-struct{}{}
 }
 return err
}
"""
assert s.count("laneSubmit(")==2 and "lane:lane" in s
p.write_text(s)
subprocess.run(["gofmt","-w",str(p)],check=True)
