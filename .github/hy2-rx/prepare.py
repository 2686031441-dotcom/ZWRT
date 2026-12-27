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
edit("connection.go","type Conn struct {","type Conn struct {\n rxControl rxWindow\n rxStaged int\n rxDone bool\n rxPlan *handshake.RXPlan")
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
    if rxLab {defer func(){if c.rxPlan!=nil{c.rxPlan.Close()}}()}
    if rxPin && c.perspective==protocol.PerspectiveClient {defer rxLock(1,&rxPinOK)()}""")
edit("sys_conn_oob.go","c.messages = c.messages[:n]","""if rxLab {rxBatches.Add(1);rxPackets.Add(uint64(n))}
    c.messages = c.messages[:n]""")
# Drain in short ordered groups only after handshake, retaining original ACK budget.
src=(q/"connection.go").read_text()
start=src.index("func (c *Conn) handlePackets()")
end=src.index("func (c *Conn) handleOnePacket",start)
part=src[start:end]
body=part[part.index("if rxLab && c.perspective"):part.index("c.receivedPacketMx.Lock()",part.index("processed, err := c.handleOnePacket"))]
assert body.count("return false, err")==1 and "rxObserve" in body
body=body.replace("return false, err","""if pre{c.rxPlan.Abort()}
 for j:=i+1;j<n;j++ {buf[j].buffer.Decrement();buf[j].buffer.MaybeRelease()}
 c.receivedPacketMx.Lock();c.rxStaged=0;c.receivedPacketMx.Unlock()
 return false,err""")
bulk="""func(c *Conn) rxDrainPackets()(wasProcessed bool, _ error){
 var buf [12]receivedPacket
 left:=maxPacketsToProcess
 c.receivedPacketMx.Lock()
 for left>0 && !c.receivedPackets.Empty(){
    n:=min(left,rxWidth,c.receivedPackets.Len())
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
    pre:=c.preOpen(buf[:n])
    for i:=0;i<n;i++ {
      if pre{c.rxPlan.Select(i)}
      p:=buf[i]
      """+body+"""
    }
    if pre{c.rxPlan.Reset()}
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
 sec "zte/zx279133sec"
)
var rxTrial=os.Getenv("ZX_RX_TEST")=="1"
var rxProd=sec.RXProfile!=""
var rxLab=rxProd || rxTrial
var rxAdaptive=!rxProd && rxLab && os.Getenv("ZX_RX_ADAPT")=="1"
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
var rxDrain=rxProd || rxLab && os.Getenv("ZX_RX_DRAIN")=="1"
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
var rxPin=rxProd || rxLab && os.Getenv("ZX_RX_PIN")=="1"
var rxWake=rxProd || rxLab && os.Getenv("ZX_RX_WAKE")=="1"
var rxLimit=func()int{if rxProd{return 4096};return rxBound(os.Getenv("ZX_RX_LIMIT"))}()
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
var rxLocks [2]atomic.Bool
func rxLock(cpu int,counter *atomic.Uint64) func(){
 if !rxLocks[cpu].CompareAndSwap(false,true){return func(){}}
 runtime.LockOSThread()
 var old,one unix.CPUSet
 one.Set(cpu)
 if unix.SchedGetaffinity(0,&old)!=nil || !old.IsSet(cpu) || unix.SchedSetaffinity(0,&one)!=nil {
    runtime.UnlockOSThread();rxLocks[cpu].Store(false)
    return func(){}
 }
 counter.Add(1)
 return func(){if unix.SchedSetaffinity(0,&old)==nil {runtime.UnlockOSThread()};rxLocks[cpu].Store(false)}
}
func init(){
 if rxLab {rxRegisterStats()}
 if !rxTrial{return}
 go func(){for range time.Tick(500*time.Millisecond){
 fmt.Fprintf(os.Stderr,"RXPUT %d %d %d %d %d\\n",rxPutOps.Load(),rxPutCount.Load(),rxPutFull.Load(),rxLate.Load(),rxReaderOK.Load())
 rxLogBatch()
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
tracked=Path("core/common/zxsec/aead.go")
assert "type trackedZXSecAEAD struct" in tracked.read_text()
tracked.write_text(tracked.read_text()+r'''
// ZXSECReceiveGCM lends the current backend to synchronous QUIC receive only.
// The owning tracked session stays alive through both worker completions.
func (t *trackedZXSecAEAD) ZXSECReceiveGCM() cipher.AEAD {
 if t==nil || t.closed.Load(){return nil}
 return t.AEAD
}
''')
subprocess.run(["gofmt","-w",str(tracked)],check=True)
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

edit("internal/handshake/updatable_aead.go","type updatableAEAD struct {","type updatableAEAD struct {\n rxPlan *RXPlan")
edit("internal/handshake/updatable_aead.go","dec, err := a.rcvAEAD.Open(dst, a.nonceBuf, src, ad)","dec, err := a.openCurrent(dst,src,ad,pn)")
(q/"rx_open.go").write_text(r'''package quic
import (
 "os"
 "fmt"
 "github.com/sagernet/quic-go/internal/handshake"
 "github.com/sagernet/quic-go/internal/wire"
 sec "zte/zx279133sec"
)
var rxMode=func()string{if rxProd{return "batch"};return os.Getenv("ZX_RX_SEC")}()
var rxWidth=func()int{if rxProd||os.Getenv("ZX_RX_WIDTH")=="12"{return 12};return 8}()
func rxProfileGroup()bool{return sec.RXProfile=="group"||sec.RXProfile=="split"}
func rxProfileSplit()bool{return sec.RXProfile=="split"}
func rxRegisterStats(){
 sec.RXReadCounters=func()map[string]uint64{return map[string]uint64{
 "prepared":handshake.RXPrepared.Load(),"used":handshake.RXUsed.Load(),"header":handshake.RXMemoHits.Load(),
 "abort_tail":handshake.RXStopTail.Load(),"skipped":handshake.RXSkipped.Load(),"unvisited":handshake.RXUnvisited.Load(),
 "key":handshake.RXWrongKey.Load(),"pn":handshake.RXWrongPN.Load(),"aad":handshake.RXWrongAD.Load(),"body":handshake.RXWrongBody.Load(),
 "batch_err":handshake.RXErrors.Load(),"op_err":sec.RXFailed.Load(),"queue_drop":rxDrops.Load(),"peak":rxPeak.Load(),
 "packets":rxCount.Load(),"samples":rxN.Load(),"wait_us":rxTime.Load(),"max_us":rxMax.Load(),
 "ingress":rxPutCount.Load(),"ingress_ops":rxPutOps.Load(),"limit":uint64(rxLimit),"width":uint64(rxWidth),"socket":rxBuf.Load(),
 }}
}
func rxLogBatch(){
 fmt.Fprintf(os.Stderr,"RXHEADER %d\n",handshake.RXMemoHits.Load())
 if rxPut {fmt.Fprintln(os.Stderr,"RXPUTMODE 1")}
 if rxMode=="batch"||rxMode=="parallel"{
 fmt.Fprintf(os.Stderr,"RXSLOT %d %d %d\n",sec.RXLeased.Load(),sec.RXReturned.Load(),sec.RXFailed.Load())
 fmt.Fprintf(os.Stderr,"RXSEC %d %d %d %d %d\n",handshake.RXPrepared.Load(),handshake.RXUsed.Load(),handshake.RXRejected.Load(),handshake.RXErrors.Load(),handshake.RXParallel.Load())
 }
}
func(c *Conn) preOpen(buf []receivedPacket)bool{
 if len(buf)<2 || (rxMode!="batch" && rxMode!="parallel"){return false}
 u,ok:=c.unpacker.(*packetUnpacker);if !ok{return false}
 o,err:=u.cs.Get1RTTOpener();if err!=nil{return false}
 if c.rxPlan==nil {c.rxPlan=new(handshake.RXPlan)}
 p:=c.rxPlan
 if !p.Start(o){return false}
 for i:=range buf{
   data:=buf[i].data
   if len(data)<512 || len(data)>2048 || data[0]&0xc0!=0x40{continue}
   h:=p.Header(i)
   copy(h,data)
   l,pn,pnl,kp,e:=u.unpackShortHeader(o,h)
   if e!=nil && e!=wire.ErrInvalidReservedBits{continue}
   p.Stage(i,l,o.DecodePacketNumber(pn,pnl),kp,data)
   if e==nil && handshake.RXMemo {p.Remember(i,u.shortHdrConnIDLen,data)}
 }
 p.Submit(len(buf),rxMode=="parallel")
 return true
}
''')
(q/"internal/handshake/rx_open.go").write_text(r'''package handshake

import (
 "bytes"
 "crypto/cipher"
 "encoding/binary"
 "os"
 "runtime"
 "sync/atomic"
 "github.com/sagernet/quic-go/internal/protocol"
 sec "zte/zx279133sec"
)

var RXMemoHits atomic.Uint64
var RXMemo=sec.RXProfile!="" || (os.Getenv("ZX_RX_TEST")=="1" && os.Getenv("ZX_RX_HEADER")=="1")
var RXStopTail,RXSkipped,RXWrongKey,RXWrongPN,RXWrongAD,RXWrongBody,RXUnvisited atomic.Uint64
var RXPrepared,RXUsed,RXRejected,RXErrors,RXParallel atomic.Uint64
var nativeCheck=runtime.GOARCH=="amd64" && os.Getenv("ZX_RX_NATIVE")=="1"
type RXPlan struct{
 a *updatableAEAD
 key *xorNonceAEAD
 index int
 visited [12]bool
 protected [12][48]byte
 headerLen [12]int
 items [12]sec.RXItem
 pn [12]protocol.PacketNumber
 left,right sec.RXBatch
 jobs chan int
 done chan struct{}
}
func(p *RXPlan) Start(o ShortHeaderOpener)bool{
 a,ok:=o.(*updatableAEAD)
 if !ok || !a.handshakeConfirmed || a.firstRcvdWithCurrentKey==protocol.InvalidPacketNumber || a.invalidPacketLimit<=a.invalidPacketCount+12{return false}
 x,ok:=a.rcvAEAD.(*xorNonceAEAD)
 if !ok || x.aead.NonceSize()!=12 || x.aead.Overhead()!=16{return false}
 p.key=x;p.a=a;p.index=-1;return true
}
// Reuse only the previous result of header unmasking, never the packet
// number estimate or receive state. The ordinary AEAD path still checks the
// full ciphertext, AAD, active key, and the newly decoded packet number.
func(p *RXPlan) Remember(i,cid int,data []byte){
 if !RXMemo || len(data)<48 || cid<0 || cid>20 || p.items[i].L==0 {return}
 copy(p.protected[i][:],data[:48])
 p.headerLen[i]=cid+1
}
func RXRestoreHeader(o ShortHeaderOpener,cid int,data []byte)bool{
 if !RXMemo || len(data)<48 || cid<0 || cid>20{return false}
 a,ok:=o.(*updatableAEAD)
 if !ok || a==nil{return false}
 p:=a.rxPlan
 if p==nil || p.a!=a || p.index<0 || p.index>=len(p.items) || p.key!=a.rcvAEAD{return false}
 i:=p.index
 r:=&p.items[i]
 if !r.Ready || r.A<cid+2 || r.A>cid+5 || len(data)!=r.A+r.L || p.headerLen[i]!=cid+1 || !bytes.Equal(data[:48],p.protected[i][:]) {return false}
 p.headerLen[i]=0
 copy(data[:r.A],r.Header[:r.A])
 RXMemoHits.Add(1)
 return true
}
func(p *RXPlan) Header(i int)[]byte{return p.items[i].Header[:]}
func(p *RXPlan) Stage(i int, l int, pn protocol.PacketNumber,kp protocol.KeyPhaseBit,data []byte){
 if l<1 || l>48 || len(data)-l<=16 || len(data)-l>2048 || kp!=p.a.keyPhase.Bit(){return}
 r:=&p.items[i];r.A=l;r.L=len(data)-l;p.pn[i]=pn
 copy(r.Body[:r.L],data[l:])
 r.Nonce=p.key.nonceMask
 var b [8]byte;binary.BigEndian.PutUint64(b[:],uint64(pn))
 for j,t:=range b {r.Nonce[4+j]^=t}
}
func runRX(w *sec.RXBatch,key cipher.AEAD,items []sec.RXItem){
 if nativeCheck {
    for i:=range items{
      r:=&items[i];if r.L<=16{continue}
      plain,err:=key.Open(r.Plain[:0],r.Nonce[:],r.Body[:r.L],r.Header[:r.A]);r.Output=plain
      r.Ready=err==nil
      if r.Ready{RXPrepared.Add(1)}
    }
    return
 }
 n,bad:=w.OpenGroup(key,items);RXPrepared.Add(uint64(n));if bad{RXErrors.Add(1)}
}
func(p *RXPlan) Submit(n int,parallel bool){
 if parallel && n>=6 {
   if p.jobs==nil{
     p.jobs=make(chan int,1);p.done=make(chan struct{},1)
     go func(){for k:=range p.jobs{runRX(&p.left,p.key.aead,p.items[:k]);p.done<-struct{}{}};close(p.done)}()
   }
   p.jobs<-n/2
   runRX(&p.right,p.key.aead,p.items[n/2:n])
   <-p.done;RXParallel.Add(1)
 }else{runRX(&p.left,p.key.aead,p.items[:n])}
 p.a.rxPlan=p
}
func(p *RXPlan) Select(i int){p.index=i;p.visited[i]=true}
func(p *RXPlan) Abort(){p.reset(true)}
func(p *RXPlan) Reset(){p.reset(false)}
func(p *RXPlan) reset(aborted bool){
 if p.a!=nil && p.a.rxPlan==p{p.a.rxPlan=nil}
 p.a=nil;p.key=nil;p.index=-1
 for i:=range p.items{
   r:=&p.items[i]
   if r.Ready{
     switch {case p.visited[i]:RXSkipped.Add(1)
       case aborted:RXStopTail.Add(1)
       default:RXUnvisited.Add(1)}
   }
   p.visited[i]=false
   r.ReleaseRX()
   if RXMemo {p.headerLen[i]=0;clear(p.protected[i][:])}
   if r.L>16 {clear(r.Body[:r.L])}
   clear(r.Header[:]);clear(r.Nonce[:]);r.Ready=false;r.L=0;r.A=0
 }
}
func(p *RXPlan) Close(){p.Abort();if p.jobs!=nil{close(p.jobs);<-p.done;p.jobs=nil}}
func(a *updatableAEAD) openCurrent(dst,src,ad []byte,pn protocol.PacketNumber)([]byte,error){
 if p:=a.rxPlan;p!=nil && p.a==a && p.index>=0 && p.index<len(p.items){
   i:=p.index;p.index=-1;r:=&p.items[i]
   if r.Ready && p.key==a.rcvAEAD && p.pn[i]==pn && bytes.Equal(r.Header[:r.A],ad) && bytes.Equal(r.Body[:r.L],src){
     r.Ready=false;RXUsed.Add(1)
     return r.TakeRX(dst),nil
   }
   if r.Ready {
     switch {
     case p.key!=a.rcvAEAD: RXWrongKey.Add(1)
     case p.pn[i]!=pn: RXWrongPN.Add(1)
     case !bytes.Equal(r.Header[:r.A],ad): RXWrongAD.Add(1)
     default: RXWrongBody.Add(1)
     }
     r.ReleaseRX()
   }
   if r.L>0 {RXRejected.Add(1)}
 }
 return a.rcvAEAD.Open(dst,a.nonceBuf,src,ad)
}
''')
(q/"internal/handshake/rx_open_test.go").write_text(r'''package handshake
import (
 "bytes"
 "crypto/aes"
 "crypto/cipher"
 "encoding/binary"
 "testing"
 "github.com/sagernet/quic-go/internal/protocol"
)
func TestRXOpenSixRemaining(t *testing.T){
 old:=nativeCheck;nativeCheck=true;defer func(){nativeCheck=old}()
 block,_:=aes.NewCipher(make([]byte,16));g,_:=cipher.NewGCM(block)
 x:=&xorNonceAEAD{aead:g}
 a:=&updatableAEAD{rcvAEAD:x,nonceBuf:make([]byte,8),invalidPacketLimit:1024,handshakeConfirmed:true,firstRcvdWithCurrentKey:1}
 p:=new(RXPlan)
 var src [12][]byte;ad:=[]byte{0x40,0x90}
 if !p.Start(a){t.Fatal("not ready")}
 for i:=range src{
   binary.BigEndian.PutUint64(a.nonceBuf,uint64(i+2))
   src[i]=x.Seal(nil,a.nonceBuf,bytes.Repeat([]byte{1},1000),ad)
   copy(p.Header(i),ad)
   p.Stage(i,len(ad),protocol.PacketNumber(i+2),a.keyPhase.Bit(),append(append([]byte(nil),ad...),src[i]...))
 }
 count,used,tail,skip,unknown:=RXPrepared.Load(),RXUsed.Load(),RXStopTail.Load(),RXSkipped.Load(),RXUnvisited.Load()
 p.Submit(12,false)
 for i:=0;i<6;i++{
    p.Select(i);binary.BigEndian.PutUint64(a.nonceBuf,uint64(i+2))
    if _,e:=a.openCurrent(nil,src[i],ad,protocol.PacketNumber(i+2));e!=nil{t.Fatal(e)}
 }
 p.Abort();p.Close()
 if RXPrepared.Load()-count!=12||RXUsed.Load()-used!=6||RXStopTail.Load()-tail!=6||RXSkipped.Load()!=skip||RXUnvisited.Load()!=unknown||a.rxPlan!=nil{t.Fatal("unbalanced interrupted group")}
 for i:=range p.items {r:=&p.items[i];if r.Ready||r.Output!=nil||r.L!=0||p.visited[i] {t.Fatal("stale item",i)}}
}
func TestRXOpenOrder(t *testing.T){
 origMemo:=RXMemo;RXMemo=true;defer func(){RXMemo=origMemo}()
 old:=nativeCheck;nativeCheck=true;defer func(){nativeCheck=old}()
 b,_:=aes.NewCipher(make([]byte,16));g,_:=cipher.NewGCM(b)
 x:=&xorNonceAEAD{aead:g};x.nonceMask[3]=57;x.nonceMask[11]=189
 a:=&updatableAEAD{rcvAEAD:x,nonceBuf:make([]byte,8),invalidPacketLimit:1024,handshakeConfirmed:true,firstRcvdWithCurrentKey:1}
 p:=new(RXPlan);defer p.Close()
 for _,parallel:=range []bool{false,true,true}{
   if !p.Start(a){t.Fatal("not ready")}
   var src [12][]byte
   ad:=[]byte{0x40,0x90}
   plain:=bytes.Repeat([]byte{0x44},1170)
   numbers:=[12]int{55,54,57,56,58,59,60,61,65,62,64,63}
   for i,v:=range numbers{
     binary.BigEndian.PutUint64(a.nonceBuf,uint64(v))
     src[i]=x.Seal(nil,a.nonceBuf,plain,ad)
     if i==1 {src[i][0]^=1}
     copy(p.Header(i),ad)
     p.Stage(i,len(ad),protocol.PacketNumber(v),a.keyPhase.Bit(),append(append([]byte(nil),ad...),src[i]...))
   }
   p.Submit(12,parallel)
   if p.items[1].Ready{t.Fatal("invalid tag")}
   raw:=append([]byte{0x41,0x31},src[0]...)
   p.Remember(0,0,raw);p.Select(0)
   raw[14]^=1
   if RXRestoreHeader(a,0,raw){t.Fatal("changed sample")}
   raw[14]^=1
   if RXRestoreHeader(a,1,raw)||RXRestoreHeader(a,0,raw[:47]){t.Fatal("invalid shape")}
   a.rcvAEAD=&xorNonceAEAD{aead:g}
   if RXRestoreHeader(a,0,raw){t.Fatal("wrong key")}
   a.rcvAEAD=x
   if !RXRestoreHeader(a,0,raw)||!bytes.Equal(raw[:2],ad)||!bytes.Equal(raw[2:],src[0]){t.Fatal("header restore")}
   raw[0]=0x41;raw[1]=0x31
   if RXRestoreHeader(a,0,raw){t.Fatal("expired saved header")}
   p.Remember(1,0,raw);p.Select(1)
   if RXRestoreHeader(a,0,raw){t.Fatal("failed packet")}

   before:=RXUsed.Load()
   wk,wp,wa,wb:=RXWrongKey.Load(),RXWrongPN.Load(),RXWrongAD.Load(),RXWrongBody.Load()
   for i,v:=range numbers{
     p.Select(i);header:=ad
     if i==2{v++}
     if i==3{header=[]byte{9,9}}
     if i==4{src[i][400]^=1}
     if i==5{a.rcvAEAD=&xorNonceAEAD{aead:g}}
     binary.BigEndian.PutUint64(a.nonceBuf,uint64(v))
     out,err:=a.openCurrent(nil,src[i],header,protocol.PacketNumber(v))
     a.rcvAEAD=x
     if i>0&&i<=5 {if err==nil{t.Fatal("accepted mismatch",i)}} else if err!=nil||!bytes.Equal(plain,out){t.Fatal(i,err)}
   }
   if RXUsed.Load()-before!=7 || RXWrongKey.Load()!=wk+1 || RXWrongPN.Load()!=wp+1 || RXWrongAD.Load()!=wa+1 || RXWrongBody.Load()!=wb+1 {t.Fatal("reuse mismatch")}
   p.Reset()
   if a.rxPlan!=nil || p.items[0].Ready || p.items[11].Output!=nil {t.Fatal("stale group")}
 }
}
''')
(sdk/"rx_open.go").write_text(r'''package zx279133sec

import (
 "crypto/cipher"
 "runtime"
 "os"
 "sync/atomic"
)

// Only a named opt-in profile or the explicit offline test environment enables RX.
var RXProfile = func()string{
 if runtime.GOARCH!="arm64"{return ""}
 var name string
 if os.Getenv("ZX_RX_TEST")=="1"{name=os.Getenv("ZX_RX_PROFILE")}else{
   exe,err:=os.Executable()
   if err!=nil||exe!="/etc/prism/core/sing-box"{return ""}
   b,err:=os.ReadFile("/etc/prism/sec-recovery/rx13.mode")
   if err!=nil{return ""}
   name=string(b);if len(name)>0&&name[len(name)-1]=='\n'{name=name[:len(name)-1]}
 }
 switch name {case "memo","group","split":return name}
 return ""
}()
var RXReadCounters func()map[string]uint64
func RXSnapshot()map[string]uint64{if RXReadCounters==nil{return nil};return RXReadCounters()}
var useSlots=os.Getenv("ZX_RX_SLOT")=="1" && os.Getenv("ZX_RX_TEST")=="1"
var RXLeased,RXReturned,RXFailed atomic.Uint64
// Only the receiver owns these private input snapshots and one-shot results.
// Driver access and release use the SDK's existing session/slot lifetime rules.
type RXItem struct {
 Nonce [12]byte
 Header [48]byte
 Body [2048]byte
 Plain [2048]byte
 A,L int
 Ready bool
 Output []byte
 owner *Device
 slot uint32
}
// An acquired slot pins the device mapping until the ordered consumer
// copies out. Reset also releases unused slots on mismatch, error or close.
func (r *RXItem) ReleaseRX(){
 if r.owner!=nil {
    d,off:=r.owner,r.slot
    r.Output=nil;r.owner=nil;r.slot=0
    d.ReleaseSlot(off)
    RXReturned.Add(1)
 } else {clear(r.Output);r.Output=nil}
 r.Ready=false
}
func (r *RXItem) TakeRX(dst []byte)[]byte{
 out:=append(dst,r.Output...)
 r.ReleaseRX()
 return out
}
type RXBatch struct {
 ops [12]Op
 slots [12][]byte
 offset [12]uint32
 which [12]int
}
func (w *RXBatch) OpenGroup(a cipher.AEAD, items []RXItem) (int,bool) {
 q,ok:=a.(*quicSECAEAD)
 if !ok || q.closed.Load() || len(items)<2 || len(items)>len(w.ops){return 0,false}
 defer runtime.KeepAlive(q)
 inner:=q.AEAD
 if t,tracked:=inner.(interface{ ZXSECReceiveGCM() cipher.AEAD });tracked{inner=t.ZXSECReceiveGCM()}
 g,ok:=inner.(*hwGCM)
 if !ok || g.closed.Load() || g.dev.batcher==nil {return 0,false}
 defer runtime.KeepAlive(g)
 d:=g.dev
 n:=0
 for i:=range items {
   r:=&items[i];r.Ready=false
   l:=r.L-gcmTagSize
   if l<=0 || l<g.minHWBytes || r.L>len(r.Body) || r.A<=0 || r.A>len(r.Header) || r.A>maxInlineAAD || r.A+r.L>MaxDataLen || uint32(maxInlineAAD+r.L)>d.info.SlotSize {continue}
   if n>=d.batcher.maxBatch || (d.info.MaxBatch>0 && n>=int(d.info.MaxBatch)){break}
   off,buf,acq:=d.TryAcquireSlot(); if !acq {break}
   w.offset[n]=off;w.which[n]=i;w.slots[n]=buf
   copy(buf[:r.A],r.Header[:r.A]);copy(buf[maxInlineAAD:],r.Body[:r.L])
   op:=&w.ops[n]
   *op=Op{SessID:g.sessID,Dir:DirDecrypt,TagLen:gcmTagSize,AADLen:uint16(r.A),AADOff:off,DataOff:off+maxInlineAAD,PayloadLen:uint32(l),Status:-1}
   copy(op.IV[:12],r.Nonce[:])
   n++
 }
 var err error
 if n>1{
    _,err=d.SubmitBatch(w.ops[:n:n])
    sdkStats.batch.recordSubmit(n)
 }
 good:=0
 for j:=0;j<n;j++{
   op:=&w.ops[j];r:=&items[w.which[j]];l:=r.L-gcmTagSize
   if n>1 && err==nil && op.Status==0 {
      src:=w.slots[j][maxInlineAAD:maxInlineAAD+l:maxInlineAAD+l]
      if useSlots {
         r.owner=d;r.slot=w.offset[j];r.Output=src;RXLeased.Add(1)
      }else{copy(r.Plain[:l],src);r.Output=r.Plain[:l]}
      r.Ready=true;good++
      sdkStats.aesGCM.rx.recordHW(l)
      quicOpenCalls.Add(1);quicOpenBytes.Add(uint64(l))
   }
   if n>1 && err==nil && op.Status!=0 {RXFailed.Add(1)}
   if r.owner==nil {d.ReleaseSlot(w.offset[j])};w.slots[j]=nil;*op=Op{}
 }
 return good,err!=nil
}
''')
subprocess.run(["gofmt","-w",str(q/"rx_open.go"),str(q/"internal/handshake/rx_open.go"),str(q/"internal/handshake/rx_open_test.go"),str(q/"internal/handshake/updatable_aead.go"),str(sdk/"rx_open.go")],check=True)

(sdk/"rx_slot_test.go").write_text(r'''package zx279133sec
import ("testing";"sync/atomic";"bytes")
func TestRXSlotLifetime(t *testing.T){
 d:=&Device{arena:make([]byte,256),info:Info{SlotSize:256},slotPool:make(chan uint32,1),slotUsed:make([]atomic.Bool,1)}
 d.slotPool<-0
 for k:=0;k<100;k++{
  off,buf,ok:=d.TryAcquireSlot();if !ok{t.Fatal(k)}
  buf[0]=42
  r:=RXItem{Ready:true,Output:buf[:1],owner:d,slot:off}
  if _,_,ok:=d.TryAcquireSlot();ok{t.Fatal("premature reuse")}
  if k%2==0 {
    got:=r.TakeRX([]byte{2});buf[0]=0
    if !bytes.Equal(got,[]byte{2,42}){t.Fatal("result alias")}
  }else{r.ReleaseRX()}
  r.ReleaseRX()
  if r.Ready||r.owner!=nil||r.Output!=nil||len(d.slotPool)!=1||d.state.Load()!=0{t.Fatal("slot leak")}
 }
}
''')

edit("connection.go","// drain queued packets that will never be processed\n\t\tc.receivedPacketMx.Lock()", """// drain queued packets that will never be processed
        c.receivedPacketMx.Lock()
        c.rxDone=true""")
edit("transport.go","func (t *Transport) listen(conn rawConn) {", """func (t *Transport) listen(conn rawConn) {
 var in rxIncoming
 oob,_:=conn.(*oobConn)
 if rxReadPin && oob!=nil {defer rxLock(0,&rxReaderOK)()}
 if rxPut {defer in.flush()}""")
edit("transport.go","p, err := conn.ReadPacket()", """p, err := conn.ReadPacket()
 if rxPut && err!=nil {in.flush()}""")
edit("transport.go","\t\tt.handlePacket(p)\n\t}\n}", """        if rxPut && oob!=nil && !rxAdaptive && len(p.data)>0 && p.buffer!=nil && !wire.IsLongHeaderPacket(p.data[0]) && wire.IsPotentialQUICPacket(p.data[0]){
            t.dispatchIncoming(p,&in)
            if int(oob.readPos)>=len(oob.messages){in.flush()}
        }else{
            in.flush()
            t.handlePacket(p)
        }
    }
}""")
edit("transport.go","func (t *Transport) handlePacket(p receivedPacket) {", """func(t *Transport) handlePacket(p receivedPacket){t.dispatchIncoming(p,nil)}
func(t *Transport) dispatchIncoming(p receivedPacket,in *rxIncoming){""")
edit("transport.go","handler.handlePacket(p)", """if in!=nil {
    if c:=rxClient(handler);c!=nil {
      in.push(c,p)
      return
    }
    in.flush()
 }
 handler.handlePacket(p)""")
edit("transport.go","// RFC 9000 section 10.3.1 requires", """if in!=nil{in.flush()}
 // RFC 9000 section 10.3.1 requires""")
(q/"rx_in_linux.go").write_text(r'''package quic
import (
 "os"
 "sync/atomic"
 "github.com/sagernet/quic-go/internal/protocol"
)
func rxClient(h packetHandler)*Conn {
 var c *Conn
 switch v:=h.(type){case *Conn:c=v;case *wrappedConn:if v!=nil&&v.testHooks==nil{c=v.Conn}}
 if c!=nil && c.perspective==protocol.PerspectiveClient{return c};return nil
}
var rxPut=rxProfileGroup() || (!rxProd && rxTrial && os.Getenv("ZX_RX_PUT")=="1")
var rxReadPin=rxProfileSplit() || (!rxProd && rxTrial && os.Getenv("ZX_RX_READPIN")=="1")
var rxReaderOK,rxPutOps,rxPutCount,rxPutFull,rxLate atomic.Uint64
type rxIncoming struct{
 dst *Conn
 n int
 buf [12]receivedPacket
}
func(in *rxIncoming) push(c *Conn,p receivedPacket){
 if in.dst!=c {in.flush();in.dst=c}
 in.buf[in.n]=p;in.n++
 if in.n==len(in.buf){in.flush()}
}
func(in *rxIncoming) flush(){
 if in.n==0{return}
 c,n:=in.dst,in.n
 c.receivedPacketMx.Lock()
 depth:=c.receivedPackets.Len()
 room:=max(0,rxLimit-depth-c.rxStaged)
 k:=min(n,room)
 closed:=c.rxDone
 if closed{k=0}
 for i:=0;i<k;i++{c.receivedPackets.PushBack(in.buf[i])}
 high:=depth+c.rxStaged+k
 c.receivedPacketMx.Unlock()
 if k!=0 {
    rxMaximum(&rxPeak,uint64(high))
    if depth==0||!rxWake{select{case c.notifyReceivedPacket<-struct{}{}:default:}}
 }
 if n!=k{
    if closed{rxLate.Add(uint64(n-k))}else{rxDrops.Add(uint64(n-k));rxPutFull.Add(uint64(n-k))}
    if !closed{c.rxLogShortDrops(in.buf[k:n])}
    for i:=k;i<n;i++{b:=in.buf[i].buffer;b.Decrement();b.MaybeRelease()}
 }
 rxPutOps.Add(1);rxPutCount.Add(uint64(n))
 clear(in.buf[:n]);in.dst=nil;in.n=0
}
''')
(q/"rx_in_linux_test.go").write_text(r'''package quic
import ("testing";"github.com/sagernet/quic-go/internal/protocol")
func TestRXPutWrapper(t *testing.T){
 c:=&Conn{perspective:protocol.PerspectiveClient};s:=&Conn{perspective:protocol.PerspectiveServer}
 if rxClient(c)!=c || rxClient(&wrappedConn{Conn:c})!=c || rxClient(&wrappedConn{Conn:s})!=nil || rxClient(nil)!=nil || rxClient(&wrappedConn{Conn:c,testHooks:new(connTestHooks)})!=nil{t.Fatal("unexpected handler")}
}
func TestRXPut(t *testing.T){
 var a,b Conn
 a.receivedPackets.Init(8);b.receivedPackets.Init(8)
 a.notifyReceivedPacket=make(chan struct{},1);b.notifyReceivedPacket=make(chan struct{},1)
 mk:=func(v byte)receivedPacket{z:=getPacketBuffer();z.Data=z.Data[:1];z.Data[0]=v;return receivedPacket{buffer:z,data:z.Data}}
 var in rxIncoming
 before:=rxDrops.Load()
 a.rxStaged=rxLimit-2
 for i:=0;i<3;i++{in.push(&a,mk(byte(i)))}
 in.push(&b,mk(4))
 if a.receivedPackets.Len()!=2||len(a.notifyReceivedPacket)!=1||rxDrops.Load()!=before+1{t.Fatal("bounds/wakeup")}
 for i:=0;i<2;i++{p:=a.receivedPackets.PopFront();if p.data[0]!=byte(i){t.Fatal("order")};p.buffer.Release()}
 for i:=5;i<17;i++{in.push(&b,mk(byte(i)))}
 in.flush();in.flush()
 if b.receivedPackets.Len()!=13||len(b.notifyReceivedPacket)!=1{t.Fatal("boundary or tail lost")}
 for i:=4;i<17;i++{p:=b.receivedPackets.PopFront();if p.data[0]!=byte(i){t.Fatal("cross connection")};p.buffer.Release()}
 b.rxDone=true;in.push(&b,mk(17));in.flush()
 if !b.receivedPackets.Empty()||in.dst!=nil{t.Fatal("late packet")}
}
''')
subprocess.run(["gofmt","-w",*[str(q/p) for p in ["rx_in_linux.go","rx_in_linux_test.go","transport.go","connection.go"]]],check=True)

with (q/"connection.go").open("a") as f:
 f.write("""
func (c *Conn) rxLogShortDrops(batch []receivedPacket) {
 if c.qlogger==nil {return}
 for _,p:=range batch {
  c.qlogger.RecordEvent(qlog.PacketDropped{Raw:qlog.RawInfo{Length:int(p.Size())},Trigger:qlog.PacketDropDOSPrevention})
 }
}
""")
subprocess.run(["gofmt","-w",str(q/"connection.go")],check=True)

assert "t.dispatchIncoming(p" in (q/"transport.go").read_text()

edit("packet_unpacker.go","l, pn, pnLen, kp, parseErr := u.unpackShortHeader(opener, data)", """l, pn, pnLen, kp, parseErr := u.rxParseOnce(opener, data)""")
with (q/"packet_unpacker.go").open('a') as f:
 f.write("""
func (u *packetUnpacker) rxParseOnce(o handshake.ShortHeaderOpener, data []byte) (int, protocol.PacketNumber, protocol.PacketNumberLen, protocol.KeyPhaseBit, error) {
 if handshake.RXRestoreHeader(o,u.shortHdrConnIDLen,data) {
    return wire.ParseShortHeader(data,u.shortHdrConnIDLen)
 }
 return u.unpackShortHeader(o,data)
}
""")
subprocess.run(["gofmt","-w",str(q/"packet_unpacker.go")],check=True)

# Extend the existing local /zxsec counters without raw packets, addresses or session IDs.
sc=sdk/"quic_sec.go"
ss=sc.read_text()
assert ss.count("type QUICSECTelemetry struct {")==1 and ss.count("return QUICSECTelemetry{")==1
sc.write_text(ss.replace("type QUICSECTelemetry struct {","type QUICSECTelemetry struct {\n Profile string `json:\"profile\"`\n Receive map[string]uint64 `json:\"receive\"`").replace("return QUICSECTelemetry{","return QUICSECTelemetry{\n Profile:RXProfile,Receive:RXSnapshot(),"))
subprocess.run(["gofmt","-w",str(sc)],check=True)
