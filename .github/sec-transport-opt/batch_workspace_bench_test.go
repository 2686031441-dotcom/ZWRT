// SPDX-License-Identifier: MIT
package zx279133sec

import "testing"

func BenchmarkSECSubmitSingle(b *testing.B) {
	c := newBatchCoalescer(32, func(ops []Op) (bool, error) {
		for i := range ops { ops[i].Status = 0 }
		return true, nil
	})
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		op := Op{SessID: 7, PayloadLen: 1350}
		if err := c.Submit(&op); err != nil || op.Status != 0 { b.Fatal(err) }
	}
}

func BenchmarkSECSubmitParallel(b *testing.B) {
	c := newBatchCoalescer(32, func(ops []Op) (bool, error) {
		for i := range ops { ops[i].Status = 0 }
		return true, nil
	})
	b.ReportAllocs()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			op := Op{SessID: 7, PayloadLen: 1350}
			if err := c.Submit(&op); err != nil || op.Status != 0 { b.Error(err) }
		}
	})
}
