package handshake

import "io"

func closeQUICCipher(v any) {
	if c, ok := v.(io.Closer); ok { _ = c.Close() }
}

func (f *xorNonceAEAD) Close() error {
	closeQUICCipher(f.aead)
	return nil
}

func (s *longHeaderSealer) Close() error {
	closeQUICCipher(s.aead)
	return nil
}

func (o *longHeaderOpener) Close() error {
	closeQUICCipher(o.aead)
	return nil
}

func (a *updatableAEAD) Close() error {
	if a == nil { return nil }
	closeQUICCipher(a.prevRcvAEAD)
	closeQUICCipher(a.rcvAEAD)
	closeQUICCipher(a.sendAEAD)
	closeQUICCipher(a.nextRcvAEAD)
	closeQUICCipher(a.nextSendAEAD)
	a.prevRcvAEAD = nil; a.rcvAEAD = nil; a.sendAEAD = nil
	a.nextRcvAEAD = nil; a.nextSendAEAD = nil
	return nil
}

func (h *cryptoSetup) closeQUICSECResources() {
	closeQUICCipher(h.initialOpener); closeQUICCipher(h.initialSealer)
	closeQUICCipher(h.handshakeOpener); closeQUICCipher(h.handshakeSealer)
	closeQUICCipher(h.zeroRTTOpener); closeQUICCipher(h.zeroRTTSealer)
	h.initialOpener = nil; h.initialSealer = nil
	h.handshakeOpener = nil; h.handshakeSealer = nil
	h.zeroRTTOpener = nil; h.zeroRTTSealer = nil
	_ = h.aead.Close()
}

// The connection owner calls this after constructing CONNECTION_CLOSE.
// cryptoSetup.Close itself runs too early to release packet-protection state.
func (h *cryptoSetup) ReleaseQUICSECResources() {
	h.closeQUICSECResources()
}
