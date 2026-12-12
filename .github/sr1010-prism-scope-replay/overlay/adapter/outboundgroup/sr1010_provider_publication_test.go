package outboundgroup

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/metacubex/mihomo/adapter"
	"github.com/metacubex/mihomo/adapter/outbound"
	"github.com/metacubex/mihomo/adapter/provider"
	"github.com/metacubex/mihomo/common/utils"
	"github.com/metacubex/mihomo/component/resource"
	C "github.com/metacubex/mihomo/constant"
	P "github.com/metacubex/mihomo/constant/provider"
)

// Two independent local peers. The single byte returned goes only through
// the established SOCKS CONNECT stream, not via diagnostics or proxy names.
func sr1010LoopbackSOCKS(t *testing.T, reply byte) int {
	t.Helper()
	l, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		done <- func() error {
			c, err := l.AcceptTCP()
			if err != nil {
				return err
			}
			defer c.Close()
			_ = c.SetDeadline(time.Now().Add(4 * time.Second))
			recv := func(n int) ([]byte, error) { b := make([]byte, n); _, e := io.ReadFull(c, b); return b, e }
			if b, e := recv(3); e != nil || string(b) != "\x05\x01\x00" {
				return fmt.Errorf("hello %x: %v", b, e)
			}
			if _, e := c.Write([]byte{5, 0}); e != nil {
				return e
			}
			if b, e := recv(10); e != nil || string(b) != "\x05\x01\x00\x01\xc0\x00\x02\x09\x23\x28" {
				return fmt.Errorf("destination %x: %v", b, e)
			}
			if _, e := c.Write([]byte{5, 0, 0, 1, 127, 0, 0, 1, 0, 1}); e != nil {
				return e
			}
			if b, e := recv(1); e != nil || b[0] != 0x42 {
				return fmt.Errorf("request %x: %v", b, e)
			}
			_, e := c.Write([]byte{reply})
			return e
		}()
	}()
	t.Cleanup(func() {
		_ = l.Close()
		select {
		case e := <-done:
			if e != nil && !t.Failed() {
				t.Error(e)
			}
		case <-time.After(5 * time.Second):
			t.Error("SOCKS peer did not exit")
		}
	})
	return l.Addr().(*net.TCPAddr).Port
}

func TestSR1010BackgroundFileProviderChangesSameSelectedNameAndEndpoint(t *testing.T) {
	oldPort := sr1010LoopbackSOCKS(t, 'A')
	newPort := sr1010LoopbackSOCKS(t, 'B')
	path := filepath.Join(t.TempDir(), "local-provider")
	put := func(port int) {
		t.Helper()
		if err := os.WriteFile(path, []byte(strconv.Itoa(port)+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put(oldPort)
	parse := func(b []byte) ([]C.Proxy, error) {
		port, err := strconv.Atoi(strings.TrimSpace(string(b)))
		if err != nil {
			return nil, err
		}
		proxy, err := outbound.NewSocks5(outbound.Socks5Option{
			Name: "SameName", Server: "127.0.0.1", Port: port, UDP: true,
		})
		if err != nil {
			return nil, err
		}
		return []C.Proxy{adapter.NewProxy(proxy)}, nil
	}
	hc := provider.NewHealthCheck(nil, "", 0, 0, false, utils.IntRanges[uint16]{})
	pd, err := provider.NewProxySetProvider("file-fixture", time.Hour, nil, parse, resource.NewFileVehicle(path), hc)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pd.Close() })
	// Start actual Fetcher's filesystem watcher, without HTTP API, timers,
	// rule edits, manual selection calls, or a direct test call to Update.
	if _, err := pd.Fetcher.Initial(); err != nil {
		t.Fatal(err)
	}
	group, err := NewSelector(GroupCommonOption{Name: "FixtureSelector"}, SelectorOption{DefaultSelected: "SameName"}, nil, []P.ProxyProvider{pd})
	if err != nil {
		t.Fatal(err)
	}
	m := C.Metadata{NetWork: C.TCP, DstIP: netip.MustParseAddr("192.0.2.9"), DstPort: 9000}
	round := func(want byte) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		c, err := group.DialContext(ctx, &m)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(4 * time.Second))
		if _, err := c.Write([]byte{0x42}); err != nil {
			t.Fatal(err)
		}
		b := make([]byte, 1)
		if _, err := io.ReadFull(c, b); err != nil || b[0] != want {
			t.Fatalf("peer response %q, want %q: %v", b, want, err)
		}
	}
	before := group.Unwrap(&m, false)
	v := pd.Version()
	if before == nil || group.Now() != "SameName" {
		t.Fatal("initial selector not set")
	}
	if _, ok := SR1010PilotStaticUDPLeaf(adapter.NewProxy(group)); ok {
		t.Fatal("file-backed path eligible before refresh")
	}
	round('A')
	put(newPort)
	deadline := time.Now().Add(12 * time.Second)
	for pd.Version() == v && time.Now().Before(deadline) {
		time.Sleep(25 * time.Millisecond)
	}
	if pd.Version() == v {
		t.Fatal("real file watcher did not publish")
	}
	after := group.Unwrap(&m, false)
	if after == nil || after == before || before.Name() != after.Name() || group.Now() != "SameName" {
		t.Fatal("wrong identity/name after provider publication")
	}
	round('B')
	if _, ok := SR1010PilotStaticUDPLeaf(adapter.NewProxy(group)); ok {
		t.Fatal("file-backed path eligible after refresh")
	}
	t.Log("FILE_WATCH_PUBLISHED_NEW_ADAPTER_WITH_SAME_SELECTOR_NAME_AND_DIFFERENT_ACTUAL_PEER")
}

func TestSR1010PilotScopeExcludesDynamicAndImplicitPaths(t *testing.T) {
	leaf := func(name, host, dialer string, udp bool) C.Proxy {
		t.Helper()
		p, e := outbound.NewSocks5(outbound.Socks5Option{Name: name, Server: host, Port: 1234, UDP: udp, BasicOption: outbound.BasicOption{DialerProxy: dialer}})
		if e != nil {
			t.Fatal(e)
		}
		return adapter.NewProxy(p)
	}
	good := leaf("fixed", "127.0.0.1", "", true)
	noUDP := leaf("tcp", "127.0.0.1", "", false)
	dns := leaf("name", "fixture.example", "", true)
	chained := leaf("chain", "127.0.0.1", "anything", true)
	fallback := leaf("fallback", "127.0.0.1", "", true)
	group := func(selection string, list []C.Proxy, disable bool) C.Proxy {
		t.Helper()
		hc := provider.NewHealthCheck(nil, "", 0, 0, false, utils.IntRanges[uint16]{})
		s, e := provider.NewCompatibleProvider("test-static", list, hc)
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _ = s.Close() })
		p, e := NewSelector(GroupCommonOption{Name: "static", DisableUDP: disable}, SelectorOption{DefaultSelected: selection}, fallback, []P.ProxyProvider{s})
		if e != nil {
			t.Fatal(e)
		}
		return adapter.NewProxy(p)
	}
	automatic, e := NewFallback(GroupCommonOption{Name: "automatic"}, FallbackOption{}, fallback, nil)
	if e != nil {
		t.Fatal(e)
	}
	nested := group("fixed", []C.Proxy{good}, false)
	for _, tc := range []struct {
		name    string
		p, want C.Proxy
	}{
		{"exact direct", good, good},
		{"exact manual static", nested, good},
		{"unknown selection", group("missing", []C.Proxy{good}, false), nil},
		{"implicit first", group("", []C.Proxy{good}, false), nil},
		{"duplicate name", group("fixed", []C.Proxy{good, leaf("fixed", "127.0.0.2", "", true)}, false), nil},
		{"nested selector", group("static", []C.Proxy{nested}, false), nil},
		{"selector disabled udp", group("fixed", []C.Proxy{good}, true), nil},
		{"selector fallback not permitted", group("fallback", []C.Proxy{fallback}, false), nil},
		{"automatic group", adapter.NewProxy(automatic), nil},
		{"dns endpoint", dns, nil},
		{"dialer chain", chained, nil},
		{"no udp", noUDP, nil},
		{"missing", nil, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := SR1010PilotStaticUDPLeaf(tc.p)
			if ok != (tc.want != nil) || (ok && got != tc.want) {
				t.Fatalf("eligible=%t expected=%t", ok, tc.want != nil)
			}
		})
	}
}
