// SPDX-License-Identifier: MIT
package zx279133sec

import (
	"errors"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
)

func TestWorkspaceResultAndErrorIsolation(t *testing.T) {
	want := errors.New("synthetic ioctl failure")
	for _, reuse := range []string{"1", "0"} {
		t.Run(reuse, func(t *testing.T) {
			t.Setenv("ZX279133_SEC_WORKSPACE_POOL", reuse)
			calls := 0
			c := newBatchCoalescer(8, func(ops []Op) (bool, error) {
				calls++
				for i := range ops {
					ops[i].Status = int32(ops[i].UserCookie)
				}
				if calls == 1 { return false, want }
				return true, nil
			})
			for i := 1; i <= 256; i++ {
				op := Op{SessID: uint32(i), UserCookie: uint64(i), Status: -999}
				err := c.Submit(&op)
				if (i == 1 && !errors.Is(err, want)) || (i != 1 && err != nil) {
					t.Fatalf("operation %d error %v", i, err)
				}
				if op.Status != int32(i) || op.UserCookie != uint64(i) {
					t.Fatalf("operation %d received another operation's result: %+v", i, op)
				}
			}
		})
	}
}

func TestWorkspaceConcurrentLeadershipAndResults(t *testing.T) {
	t.Setenv("ZX279133_SEC_WORKSPACE_POOL", "1")
	const workers, rounds = 64, 64
	var seen [workers * rounds]atomic.Int32
	c := newBatchCoalescer(8, func(ops []Op) (bool, error) {
		runtime.Gosched()
		for i := range ops {
			id := int(ops[i].UserCookie)
			if id < 0 || id >= len(seen) || seen[id].Add(1) != 1 {
				t.Errorf("duplicate or invalid operation %d", id)
			}
			ops[i].Status = int32(id + 1)
		}
		runtime.Gosched()
		return true, nil
	})
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for r := 0; r < rounds; r++ {
				id := w*rounds + r
				op := Op{SessID: uint32(w + 1), UserCookie: uint64(id), Status: -1}
				if err := c.Submit(&op); err != nil || op.Status != int32(id+1) {
					t.Errorf("operation %d result=%d error=%v", id, op.Status, err)
				}
			}
		}(w)
	}
	wg.Wait()
	for i := range seen {
		if seen[i].Load() != 1 { t.Fatalf("operation %d completed %d times", i, seen[i].Load()) }
	}
}
