package outboundgroup

import (
	"context"
	"sync/atomic"

	"github.com/metacubex/mihomo/common/utils"
	C "github.com/metacubex/mihomo/constant"
	P "github.com/metacubex/mihomo/constant/provider"
)

type ProxyGroup interface {
	C.ProxyAdapter

	Providers() []P.ProxyProvider
	Proxies() []C.Proxy
	Now() string
	Touch()

	Hidden() bool
	Icon() string

	URLTest(ctx context.Context, url string, expectedStatus utils.IntRanges[uint16]) (mp map[string]uint16, err error)
}

var _ ProxyGroup = (*Fallback)(nil)
var _ ProxyGroup = (*LoadBalance)(nil)
var _ ProxyGroup = (*URLTest)(nil)
var _ ProxyGroup = (*Selector)(nil)

type SelectAble interface {
	Set(string) error
	ManualSelection() string
	ForceSet(name string)
}

var _ SelectAble = (*Fallback)(nil)
var _ SelectAble = (*URLTest)(nil)
var _ SelectAble = (*Selector)(nil)

// The manual override is distinct from the currently effective healthy member.
type manualSelection struct{ value atomic.Pointer[string] }

func selectionValue(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}
func (m *manualSelection) String() string { return selectionValue(m.value.Load()) }
func (m *manualSelection) Set(s string)   { m.value.Store(&s) }
