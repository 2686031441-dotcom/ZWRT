package outbound

import "net/netip"

// SR1010HasFixedUDPPilotEndpoint is a shape check for the first fixed pilot,
// not proof that a socket connected or that a packet left the machine.
func (ss *Socks5) SR1010HasFixedUDPPilotEndpoint() bool {
	if ss == nil || ss.option == nil || !ss.SupportUDP() {
		return false
	}
	o := ss.option
	if o.ProviderName != "" || o.DialerProxy != "" || o.DialerForAPI != nil || o.Port < 1 || o.Port > 65535 {
		return false
	}
	ip, err := netip.ParseAddr(o.Server)
	return err == nil && ip.Zone() == "" && !ip.IsUnspecified() && !ip.IsMulticast()
}
