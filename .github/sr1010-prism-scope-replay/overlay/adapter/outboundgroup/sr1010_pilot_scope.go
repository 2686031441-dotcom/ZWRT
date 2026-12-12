package outboundgroup

import (
	"github.com/metacubex/mihomo/adapter"
	"github.com/metacubex/mihomo/adapter/outbound"
	"github.com/metacubex/mihomo/adapter/provider"
	C "github.com/metacubex/mihomo/constant"
)

// SR1010PilotStaticUDPLeaf limits the candidate's first pilot to a direct
// static SOCKS5 leaf, or one explicit selector over configuration-owned
// members. It is a preliminary scope filter, not an authorization.
// Integration must serialize both selection and exact identity checks with
// configuration publication, and bind the actual connected adapter object to
// the same native flow and the same configuration generation.
// Never call Unwrap on a dynamic group to infer a stable path.
func SR1010PilotStaticUDPLeaf(root C.Proxy) (*adapter.Proxy, bool) {
	wrapped, ok := root.(*adapter.Proxy)
	if !ok || wrapped == nil {
		return nil, false
	}
	if group, ok := wrapped.Adapter().(*Selector); ok {
		if group == nil || group.disableUDP || len(group.providers) != 1 {
			return nil, false
		}
		fixed, ok := group.providers[0].(*provider.CompatibleProvider)
		if !ok || fixed == nil {
			return nil, false
		}
		selection := group.ManualSelection()
		if selection == "" {
			return nil, false // no implicit first-member or empty-group fallback
		}
		var chosen C.Proxy
		for _, p := range group.GetProxies(false) {
			if p == nil || p.Name() != selection {
				continue
			}
			if chosen != nil {
				return nil, false // ambiguous exact name
			}
			chosen = p
		}
		if chosen == nil {
			return nil, false
		}
		wrapped, ok = chosen.(*adapter.Proxy)
		if !ok || wrapped == nil {
			return nil, false
		}
		fallback, _ := group.EmptyFallback().(*adapter.Proxy)
		if wrapped == fallback {
			return nil, false
		}
	}
	leaf, ok := wrapped.Adapter().(*outbound.Socks5)
	if !ok || leaf == nil || !leaf.SupportUDP() {
		return nil, false
	}
	if !leaf.SR1010HasFixedUDPPilotEndpoint() {
		return nil, false
	}
	return wrapped, true
}
