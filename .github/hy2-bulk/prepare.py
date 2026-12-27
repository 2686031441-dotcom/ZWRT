from pathlib import Path
import subprocess
def edit(p, old, new):
    path=Path(p)
    t=path.read_text()
    assert t.count(old)==1,(p,old)
    path.write_text(t.replace(old,new))
q='quic-local/receive_stream.go'
h='core/protocol/hysteria2/outbound.go'
edit(q,'type ReceiveStream struct {','''type ReceiveStream struct {
    hy2Bulk bool
    hy2LastRead time.Time''')
edit(q,'var bytesRead int\n\tvar deadlineTimer', '''var bytesRead int
    var bulkTimer *time.Timer
    var bulkStart time.Time
    var deadlineTimer''')
old='''if s.currentFrame == nil && bytesRead > 0 {
			return hasStreamWindowUpdate, hasConnWindowUpdate, bytesRead, s.closeForShutdownErr
		}'''
edit(q,old,'''if s.currentFrame == nil && bytesRead > 0 {
        // Do not delay first bytes, short transactions, tail FINs or deadline-bound reads.
        if s.hy2Bulk && s.readPos>=256<<10 && len(p)>=8192 && bytesRead<8192 &&
           s.deadline.IsZero() && !s.currentFrameIsLast && !s.cancelledLocally &&
           !s.cancelledRemotely && s.closeForShutdownErr==nil {
             const budget = 650*time.Microsecond
             now:=time.Now()
             if bulkTimer==nil {
                prev:=s.hy2LastRead
                s.hy2LastRead=now
                if now.Sub(prev)<4*time.Millisecond {
                    bulkStart=now
                    bulkTimer=time.NewTimer(budget)
                    defer bulkTimer.Stop()
                }
             }
             if bulkTimer!=nil && now.Sub(bulkStart)<budget {
                s.mutex.Unlock()
                var woke bool
                select {
                case <-s.readChan: woke=true
                case <-bulkTimer.C:
                }
                s.mutex.Lock()
                if woke {continue}
             }
        }
        return hasStreamWindowUpdate, hasConnWindowUpdate, bytesRead, s.closeForShutdownErr
    }''')
with open(q,'a') as f:
    f.write('''
// EnableHY2BulkRead is opt-in on HY2 client TCP streams only.
func (s *Stream) EnableHY2BulkRead() {
    r:=s.receiveStr
    r.mutex.Lock()
    r.hy2Bulk=true
    r.mutex.Unlock()
}
''')
edit(h,'return h.client.DialConn(ctx, destination)','''conn,err:=h.client.DialConn(ctx,destination)
    if err==nil && os.Getenv("ZX_HY2_BULK")=="1" {
       if b,ok:=any(conn).(interface{EnableHY2BulkRead()});ok{
           b.EnableHY2BulkRead()
           h.logger.DebugContext(ctx,"HY2 bulk receive enabled")
       }
    }
    return conn,err''')
subprocess.run(["gofmt","-w",q,h],check=True)
