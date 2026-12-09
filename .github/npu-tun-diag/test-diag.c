
#include <assert.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <stdarg.h>
#include <arpa/inet.h>
#undef __always_inline
#define __always_inline inline
typedef uint8_t u8;typedef uint16_t u16;typedef uint32_t u32;typedef uint64_t u64;
typedef uint32_t __be32;typedef uint64_t __be64;
typedef struct {long long counter;} atomic64_t;
#define READ_ONCE(x) (x)
#define WRITE_ONCE(x,v) ((x)=(v))
#define likely(x) (x)
#define unlikely(x) (x)
#define BIT(x) (1U<<(x))
#define le32_to_cpu(x) (x)
#define ETH_HLEN 14
#define ETH_P_IP 0x800
#define ETH_P_IPV6 0x86dd
#define IP_MF 0x2000
#define IP_OFFSET 0x1fff
#define NETIF_F_RXCSUM 1
#define ZX279133_TUN_DIAG_COOKIE "PRISM-TUN-DIAG-V1"
#define ZX279133_TUN_DIAG_COUNT 42
#define ZX279133_PPU_META3_TUN_HINT BIT(30)
#define ZX279133_PPU_META3_HASH_VALID BIT(31)
#define ZX279133_PPU_META3_L3_UNFRAG BIT(29)
#define ZX279133_LAN_RX_QUEUE_COUNT 8
#define ZX279133_LAN_TRANSPORT_VID_MIN 4
#define ZX279133_RX_PAGE_SIZE 4096
#define ZX279133_TUN_BATCH_MAX 32
#define TUN_XDP_META_CSUM_VALID_MAGIC 0x12345678
#define SKB_DATA_ALIGN(x) (((x)+63)&~63U)
#define ENODEV 19
#define rcu_read_lock() ((void)0)
#define rcu_read_unlock() ((void)0)
#define rcu_dereference(x) (x)
#define DEVICE_ATTR_RO(x) int dummy_attr_##x
#define get_unaligned(p) ({__typeof__(*(p)+0) value;memcpy(&value,(p),sizeof(value));value;})
#define put_unaligned(v,p) do{__typeof__(v) value=(v);memcpy((p),&value,sizeof(value));}while(0)
static void atomic64_inc(atomic64_t *v){v->counter++;}
static long long atomic64_read(const atomic64_t *v){return v->counter;}
static u16 get_unaligned_be16(const void *p){u16 v;memcpy(&v,p,2);return ntohs(v);}
static void put_unaligned_be16(u16 v,void *p){v=htons(v);memcpy(p,&v,2);}
static void u64_stats_inc(u64 *v){(*v)++;}static void u64_stats_add(u64 *v,u64 n){*v+=n;}
struct iphdr{u8 b[20];};struct ipv6hdr{u8 b[40];};struct tcphdr{u8 b[20];};struct udphdr{u8 b[8];};struct icmphdr{u8 b[8];};struct icmp6hdr{u8 b[8];};
struct skb_shared_info{u8 b[256];};struct xdp_frame{u8 b[64];};struct xdp_buff{u8 *data_meta,*data;};
struct page{u8 data[4096];};struct net_device{bool running;unsigned int mtu,features;u8 dev_addr[6];};
struct zx279133_idm_desc{u32 metadata[4];};
struct zx279133_rx_stats{u64 rx_tun_bypass_hits,rx_tun_csum_valid,rx_tun_xmit_packets,rx_tun_xmit_bytes,rx_tun_route_hits,rx_tun_fallbacks;};
struct zx279133_tun_ctx{bool route_fib;u8 dev_count,dsa_vport_mask;u32 lan_port_mask;bool has_lan_gw_mac;u8 lan_gw_mac[6];u32 lan_mask_be,lan_net_be;unsigned int bypass_ip_cnt,bypass_port_cnt;int fakeip_idx;__be32 fakeip4_mask_be,fakeip4_net_be;__be64 fakeip6_mask_hi_be,fakeip6_net_hi_be;struct net_device *devs[8];};
struct zx279133_eth{bool multi_port_mode;u32 multi_wan_ports;u8 primary_hw_port;struct net_device *ndev,*pon_ndev,*lan_ndev;struct{struct net_device *ndev;}phys_ports[4];unsigned long lan_wan_vports;bool lan_dsa_active;int xdp_rxq[2];unsigned int tun_xdp_cnt[2];struct net_device *tun_xdp_dev[2];struct xdp_frame *tun_xdp_batch[2][32];atomic64_t tun_diag_count[42];u32 tun_diag_last_queue,tun_diag_last_len,tun_diag_last_word1,tun_diag_last_meta0,tun_diag_last_meta3;struct zx279133_tun_ctx *tun_ctx;};
struct device{struct zx279133_eth *eth;};struct device_attribute{int unused;};
bool zx279133_tun_diag;
static bool G_lookup,G_bypass,G_allocfail;static int G_freed,G_dropped,G_flushed;
static bool netif_running(const struct net_device *d){return d->running;}
static bool test_bit(unsigned int x,const unsigned long *p){return (*p>>x)&1;}
static bool zx279133_is_pon_hw_port(struct zx279133_eth *e,u8 p){return p==6;}
static u16 zx279133_idm_rx_lan_vport(u32 w){u16 p=(w>>16)&0x3f;return p>=4&&p<=7?p:0;}
static bool is_multicast_ether_addr(const void *p){return (*(const u8*)p)&1;}
static bool is_valid_ether_addr(const void *p){static const u8 zero[6];return !is_multicast_ether_addr(p)&&memcmp(p,zero,6);}
static bool ether_addr_equal(const void *a,const void *b){return !memcmp(a,b,6);}
static bool ipv4_is_multicast(__be32 a){return (ntohl(a)&0xf0000000U)==0xe0000000U;}
static bool ipv4_is_lbcast(__be32 a){return a==0xffffffffU;}
static bool ipv4_is_loopback(__be32 a){return (ntohl(a)>>24)==127;}
static bool ipv4_is_linklocal_169(__be32 a){return (ntohl(a)>>16)==0xa9fe;}
static bool zx279133_idm_tun_is_local_v4(const struct zx279133_tun_ctx *c,__be32 a){return false;}
static bool zx279133_idm_tun_bypass_ip4(const struct zx279133_tun_ctx *c,__be32 a,__be32 b){return G_bypass;}
static bool zx279133_idm_tun_bypass_port(const struct zx279133_tun_ctx *c,u8 p,u16 a,u16 b){return G_bypass;}
static struct net_device *zx279133_idm_tun_lookup_v4(const struct zx279133_tun_ctx *c,__be32 a,__be32 b){return G_lookup?c->devs[0]:NULL;}
static struct net_device *zx279133_idm_tun_lookup_v6(const struct zx279133_tun_ctx *c,const u8 *a,const u8 *b){return G_lookup?c->devs[0]:NULL;}
static bool zx279133_idm_tun_dev_ok(const struct net_device *d){return d&&d->running;}
static void *page_address(struct page *p){return p->data;}
static void xdp_init_buff(struct xdp_buff *x,unsigned int n,void *q){}
static void xdp_prepare_buff(struct xdp_buff *x,u8 *p,int h,unsigned int n,bool m){x->data=p+h;x->data_meta=x->data;}
static struct xdp_frame *xdp_convert_buff_to_frame(struct xdp_buff *x){static struct xdp_frame f;return G_allocfail?NULL:&f;}
static void zx279133_rx_recycle_page(struct page *p){G_freed++;}
static void zx279133_stats_rx_dropped(struct zx279133_eth *e,struct net_device *d){G_dropped++;}
static void dev_sw_netstats_rx_add(struct net_device *d,unsigned int n){}
static void zx279133_idm_tun_flush(struct zx279133_eth *e,bool s,struct zx279133_rx_stats *st){e->tun_xdp_cnt[s]=0;G_flushed++;}
static struct zx279133_eth *zx279133_eth_from_dev(struct device *d){return d->eth;}
static int sysfs_emit(char *b,const char *f,...) __attribute__((format(printf,2,3)));
static int sysfs_emit(char *b,const char *f,...){va_list a;va_start(a,f);int n=vsnprintf(b,4096,f,a);va_end(a);return n;}
static int sysfs_emit_at(char *b,int at,const char *f,...) __attribute__((format(printf,3,4)));
static int sysfs_emit_at(char *b,int at,const char *f,...){va_list a;va_start(a,f);int n=vsnprintf(b+at,4096-at,f,a);va_end(a);return n;}

static bool original_try_tun(struct zx279133_eth *eth,
				    const struct zx279133_tun_ctx *ctx,
				    bool secondary, unsigned int queue,
				    struct page *page, void *data, u16 len,
				    u32 word1, const struct zx279133_idm_desc *desc,
				    struct zx279133_rx_stats *stats)
{
	u32 meta3 = le32_to_cpu(READ_ONCE(desc->metadata[3]));
	u32 hint_mask = ZX279133_PPU_META3_TUN_HINT |
			(ctx->route_fib ? (ZX279133_PPU_META3_HASH_VALID |
					   ZX279133_PPU_META3_L3_UNFRAG) : 0U);
	struct net_device *rx_ndev = NULL;
	struct net_device *target_dev = NULL;
	const u8 *l3_tail;
	u8 *hard_start, *l3_ptr;
	struct xdp_frame *xdpf;
	struct xdp_buff xdp;
	unsigned int l3_offset, avail_len, ip_len, payload_len;
	int headroom;
	u16 meta0_hi;
	bool is_v6, csum_valid = false, route_hit = false;
	bool has_tun_hint = !!(meta3 & ZX279133_PPU_META3_TUN_HINT);

	if (likely(!(meta3 & hint_mask)) || unlikely(!ctx->dev_count))
		return false;

	if (eth->multi_port_mode) {
		u8 source_port = (word1 >> 16) & 0x3f;
		u16 eth_proto;

		if ((source_port == 0) || source_port >= 32 ||
		    !(ctx->lan_port_mask & BIT(source_port)) ||
		    zx279133_is_pon_hw_port(eth, source_port) ||
		    (READ_ONCE(eth->multi_wan_ports) & BIT(source_port)))
			return false;
		if (source_port == eth->primary_hw_port)
			rx_ndev = eth->ndev;
		else if (source_port == 4)
			rx_ndev = eth->phys_ports[0].ndev;
		else if (source_port == 3)
			rx_ndev = eth->phys_ports[1].ndev;
		else if (source_port == 2)
			rx_ndev = eth->phys_ports[2].ndev;
		else if (source_port == 1)
			rx_ndev = eth->phys_ports[3].ndev;
		if (!rx_ndev || rx_ndev == READ_ONCE(eth->pon_ndev) ||
		    !netif_running(rx_ndev) || len < ETH_HLEN + 28)
			return false;
		eth_proto = get_unaligned_be16((const u8 *)data + 12);
		if (eth_proto == ETH_P_IP)
			is_v6 = false;
		else if (eth_proto == ETH_P_IPV6)
			is_v6 = true;
		else
			return false;
		meta0_hi = get_unaligned_be16((const u8 *)data + ETH_HLEN);
		l3_offset = ETH_HLEN;
	} else {
		u16 vport = zx279133_idm_rx_lan_vport(word1);

		if (queue >= ZX279133_LAN_RX_QUEUE_COUNT || !vport ||
		    !(ctx->dsa_vport_mask &
		      BIT(vport - ZX279133_LAN_TRANSPORT_VID_MIN)) ||
		    test_bit(vport - ZX279133_LAN_TRANSPORT_VID_MIN,
			     &eth->lan_wan_vports) ||
		    !READ_ONCE(eth->lan_dsa_active) || !eth->lan_ndev ||
		    !netif_running(eth->lan_ndev) || len < 10 + 28)
			return false;
		rx_ndev = eth->lan_ndev;
		meta0_hi = (u16)(le32_to_cpu(READ_ONCE(desc->metadata[0])) >> 16);
		if ((meta0_hi & 0xf000U) == 0x4000U)
			is_v6 = false;
		else if ((meta0_hi & 0xf000U) == 0x6000U)
			is_v6 = true;
		else
			return false;
		l3_offset = 10;
	}

	if (unlikely(is_multicast_ether_addr(data) || !is_valid_ether_addr(data)))
		return false;
	if (unlikely(ctx->has_lan_gw_mac &&
		     !ether_addr_equal(data, ctx->lan_gw_mac) &&
		     !ether_addr_equal(data, rx_ndev->dev_addr)))
		goto out_maybe_fallback;

	avail_len = len - l3_offset;
	l3_tail = (const u8 *)data + l3_offset + 2;

	if (!is_v6) {
		__be32 saddr_be, daddr_be;
		u16 frag, sport, dport;
		u8 ttl, proto;

		if (unlikely(avail_len < sizeof(struct iphdr) + 8 ||
			     (meta0_hi >> 8) != 0x45U))
			goto out_maybe_fallback;
		ip_len = get_unaligned_be16(l3_tail);
		if (unlikely(ip_len < sizeof(struct iphdr) + 8 ||
			     ip_len > avail_len))
			goto out_maybe_fallback;
		frag = get_unaligned_be16(l3_tail + 4);
		ttl = l3_tail[6];
		proto = l3_tail[7];
		if (unlikely((frag & (IP_MF | IP_OFFSET)) || ttl <= 1 ||
			     (proto != IPPROTO_TCP && proto != IPPROTO_UDP &&
			      !(ctx->route_fib && proto == IPPROTO_ICMP))))
			goto out_maybe_fallback;
		saddr_be = get_unaligned((const __be32 *)(l3_tail + 10));
		daddr_be = get_unaligned((const __be32 *)(l3_tail + 14));
		if (unlikely((ctx->lan_mask_be &&
			      (daddr_be & ctx->lan_mask_be) == ctx->lan_net_be) ||
			     ipv4_is_multicast(daddr_be) ||
			     ipv4_is_lbcast(daddr_be) ||
			     ipv4_is_loopback(daddr_be) ||
			     ipv4_is_linklocal_169(daddr_be) ||
			     zx279133_idm_tun_is_local_v4(ctx, daddr_be)))
			goto out_maybe_fallback;
		if (unlikely(ctx->bypass_ip_cnt &&
			     zx279133_idm_tun_bypass_ip4(ctx, saddr_be,
							 daddr_be))) {
			u64_stats_inc(&stats->rx_tun_bypass_hits);
			return false;
		}
		payload_len = ip_len - sizeof(struct iphdr);
		if (proto == IPPROTO_TCP) {
			u8 doff;

			if (unlikely(payload_len < sizeof(struct tcphdr)))
				goto out_maybe_fallback;
			doff = l3_tail[18 + 12] >> 4;
			if (unlikely(doff < 5 ||
				     (unsigned int)doff * 4 > payload_len))
				goto out_maybe_fallback;
			sport = get_unaligned_be16(l3_tail + 18);
			dport = get_unaligned_be16(l3_tail + 20);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, proto,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else if (proto == IPPROTO_UDP) {
			u16 uh_len = get_unaligned_be16(l3_tail + 18 + 4);
			u16 uh_check = get_unaligned_be16(l3_tail + 18 + 6);

			if (unlikely(payload_len < sizeof(struct udphdr) ||
				     uh_len != payload_len))
				goto out_maybe_fallback;
			sport = get_unaligned_be16(l3_tail + 18);
			dport = get_unaligned_be16(l3_tail + 20);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, proto,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				return false;
			}
			csum_valid = (meta3 & ZX279133_PPU_META3_HASH_VALID) &&
				     uh_check != 0;
		} else {
			if (unlikely(payload_len < sizeof(struct icmphdr)))
				goto out_maybe_fallback;
			csum_valid = false;
		}
		if (ctx->fakeip_idx >= 0 && ctx->fakeip4_mask_be &&
		    (daddr_be & ctx->fakeip4_mask_be) == ctx->fakeip4_net_be) {
			target_dev = ctx->devs[ctx->fakeip_idx];
		} else if (ctx->route_fib) {
			target_dev = zx279133_idm_tun_lookup_v4(ctx, saddr_be,
								daddr_be);
			if (target_dev)
				route_hit = true;
		}
		if (!target_dev)
			goto out_maybe_fallback;
	} else {
		__be64 daddr_hi_be;
		u16 daddr_hi16, sport, dport;
		u8 nexthdr, hop_limit;

		if (unlikely(avail_len < sizeof(struct ipv6hdr) + 8 ||
			     ((meta0_hi >> 12) & 0xfU) != 6U))
			goto out_maybe_fallback;
		payload_len = get_unaligned_be16(l3_tail + 2);
		ip_len = sizeof(struct ipv6hdr) + payload_len;
		if (unlikely(payload_len < 8 || ip_len > avail_len))
			goto out_maybe_fallback;
		nexthdr = l3_tail[4];
		hop_limit = l3_tail[5];
		if (unlikely(hop_limit <= 1 ||
			     (nexthdr != IPPROTO_TCP && nexthdr != IPPROTO_UDP &&
			      !(ctx->route_fib && nexthdr == IPPROTO_ICMPV6))))
			goto out_maybe_fallback;
		daddr_hi_be = get_unaligned((const __be64 *)(l3_tail + 22));
		daddr_hi16 = get_unaligned_be16(l3_tail + 22);
		if (unlikely((daddr_hi16 & 0xff00U) == 0xff00U ||
			     (daddr_hi16 & 0xffc0U) == 0xfe80U ||
			     daddr_hi_be == 0))
			goto out_maybe_fallback;
		if (nexthdr == IPPROTO_TCP) {
			u8 doff;

			if (unlikely(payload_len < sizeof(struct tcphdr)))
				goto out_maybe_fallback;
			doff = l3_tail[38 + 12] >> 4;
			if (unlikely(doff < 5 ||
				     (unsigned int)doff * 4 > payload_len))
				goto out_maybe_fallback;
			sport = get_unaligned_be16(l3_tail + 38);
			dport = get_unaligned_be16(l3_tail + 40);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, nexthdr,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else if (nexthdr == IPPROTO_UDP) {
			u16 uh_len = get_unaligned_be16(l3_tail + 38 + 4);
			u16 uh_check = get_unaligned_be16(l3_tail + 38 + 6);

			if (unlikely(payload_len < sizeof(struct udphdr) ||
				     uh_len != payload_len || !uh_check))
				goto out_maybe_fallback;
			sport = get_unaligned_be16(l3_tail + 38);
			dport = get_unaligned_be16(l3_tail + 40);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, nexthdr,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else {
			if (unlikely(payload_len < sizeof(struct icmp6hdr)))
				goto out_maybe_fallback;
			csum_valid = false;
		}
		if (ctx->fakeip_idx >= 0 && ctx->fakeip6_mask_hi_be &&
		    (daddr_hi_be & ctx->fakeip6_mask_hi_be) ==
		    ctx->fakeip6_net_hi_be) {
			target_dev = ctx->devs[ctx->fakeip_idx];
		} else if (ctx->route_fib) {
			target_dev = zx279133_idm_tun_lookup_v6(ctx, l3_tail + 6,
								l3_tail + 22);
			if (target_dev)
				route_hit = true;
		}
		if (!target_dev)
			goto out_maybe_fallback;
	}

	if (unlikely(!zx279133_idm_tun_dev_ok(target_dev) ||
		     ip_len > READ_ONCE(target_dev->mtu)))
		goto fallback;

	hard_start = page_address(page);
	l3_ptr = (u8 *)data + l3_offset;
	headroom = l3_ptr - hard_start;
	if (unlikely(headroom < (int)(sizeof(struct xdp_frame) + sizeof(u32)) ||
		     l3_ptr + ip_len >
		     hard_start + ZX279133_RX_PAGE_SIZE -
		     SKB_DATA_ALIGN(sizeof(struct skb_shared_info))))
		goto fallback;

	/* Safe point of no return: commit 2B L3 header (SR1010) and decrement TTL. */
	if (!eth->multi_port_mode)
		put_unaligned_be16(meta0_hi, l3_ptr);
	if (!is_v6) {
		u32 check = get_unaligned_be16(l3_ptr + 10);

		check += 0x0100U;
		if (unlikely(check >= 0xffffU))
			check -= 0xffffU;
		l3_ptr[8]--;
		put_unaligned_be16((u16)check, l3_ptr + 10);
	} else {
		l3_ptr[7]--;
	}

	xdp_init_buff(&xdp, ZX279133_RX_PAGE_SIZE,
		      &eth->xdp_rxq[(queue & 7) >> 2]);
	xdp_prepare_buff(&xdp, hard_start, headroom, ip_len, true);
	if (csum_valid && (rx_ndev->features & NETIF_F_RXCSUM)) {
		xdp.data_meta = xdp.data - sizeof(u32);
		put_unaligned(TUN_XDP_META_CSUM_VALID_MAGIC,
			      (u32 *)xdp.data_meta);
		u64_stats_inc(&stats->rx_tun_csum_valid);
	}
	xdpf = xdp_convert_buff_to_frame(&xdp);
	if (unlikely(!xdpf)) {
		zx279133_rx_recycle_page(page);
		zx279133_stats_rx_dropped(eth, rx_ndev);
		return true;
	}

	dev_sw_netstats_rx_add(rx_ndev, len);
	u64_stats_inc(&stats->rx_tun_xmit_packets);
	u64_stats_add(&stats->rx_tun_xmit_bytes, ip_len);
	if (route_hit)
		u64_stats_inc(&stats->rx_tun_route_hits);
	if (eth->tun_xdp_cnt[secondary] &&
	    eth->tun_xdp_dev[secondary] != target_dev)
		zx279133_idm_tun_flush(eth, secondary, stats);
	eth->tun_xdp_dev[secondary] = target_dev;
	eth->tun_xdp_batch[secondary][eth->tun_xdp_cnt[secondary]++] = xdpf;
	if (eth->tun_xdp_cnt[secondary] == ZX279133_TUN_BATCH_MAX)
		zx279133_idm_tun_flush(eth, secondary, stats);
	return true;

out_maybe_fallback:
	if (!has_tun_hint)
		return false;
fallback:
	u64_stats_inc(&stats->rx_tun_fallbacks);
	return false;
}

static __always_inline void
zx279133_tun_diag_hit(struct zx279133_eth *eth, bool probe, unsigned int slot)
{
	if (unlikely(probe))
		atomic64_inc(&eth->tun_diag_count[slot]);
}

static bool zx279133_tun_diag_match(const void *data, unsigned int len)
{
	static const char cookie[] = ZX279133_TUN_DIAG_COOKIE;
	const u8 *p = data;
	unsigned int i;

	if (!READ_ONCE(zx279133_tun_diag) ||
	    len < sizeof(cookie) - 1 || len > 512)
		return false;
	for (i = 0; i <= len - (sizeof(cookie) - 1); i++) {
		if (!memcmp(p + i, cookie, sizeof(cookie) - 1))
			return true;
	}
	return false;
}

static void zx279133_tun_diag_rx(struct zx279133_eth *eth,
			       const struct zx279133_tun_ctx *ctx,
			       unsigned int queue, const void *data, u16 len, u32 word1,
			       const struct zx279133_idm_desc *desc,
			       bool replacement, bool xdp_ran)
{
	if (!zx279133_tun_diag_match(data, len))
		return;
	atomic64_inc(&eth->tun_diag_count[0]);
	WRITE_ONCE(eth->tun_diag_last_queue, queue);
	WRITE_ONCE(eth->tun_diag_last_len, len);
	WRITE_ONCE(eth->tun_diag_last_word1, word1);
	WRITE_ONCE(eth->tun_diag_last_meta0, le32_to_cpu(desc->metadata[0]));
	WRITE_ONCE(eth->tun_diag_last_meta3, le32_to_cpu(desc->metadata[3]));
	if (!ctx)
		atomic64_inc(&eth->tun_diag_count[1]);
	if (!replacement)
		atomic64_inc(&eth->tun_diag_count[2]);
	if (xdp_ran)
		atomic64_inc(&eth->tun_diag_count[3]);
}

static bool diagnostic_try_tun(struct zx279133_eth *eth,
				    const struct zx279133_tun_ctx *ctx,
				    bool secondary, unsigned int queue,
				    struct page *page, void *data, u16 len,
				    u32 word1, const struct zx279133_idm_desc *desc,
				    struct zx279133_rx_stats *stats)
{
	u32 meta3 = le32_to_cpu(READ_ONCE(desc->metadata[3]));
	u32 hint_mask = ZX279133_PPU_META3_TUN_HINT |
			(ctx->route_fib ? (ZX279133_PPU_META3_HASH_VALID |
					   ZX279133_PPU_META3_L3_UNFRAG) : 0U);
	struct net_device *rx_ndev = NULL;
	struct net_device *target_dev = NULL;
	const u8 *l3_tail;
	u8 *hard_start, *l3_ptr;
	struct xdp_frame *xdpf;
	struct xdp_buff xdp;
	unsigned int l3_offset, avail_len, ip_len, payload_len;
	int headroom;
	u16 meta0_hi;
	bool is_v6, csum_valid = false, route_hit = false;
	bool has_tun_hint = !!(meta3 & ZX279133_PPU_META3_TUN_HINT);
	bool diag_probe = zx279133_tun_diag_match(data, len);

	zx279133_tun_diag_hit(eth, diag_probe, 4);
	if (likely(!(meta3 & hint_mask)) || unlikely(!ctx->dev_count)) {
		zx279133_tun_diag_hit(eth, diag_probe, 5);
		return false;
	}

	if (eth->multi_port_mode) {
		u8 source_port = (word1 >> 16) & 0x3f;
		u16 eth_proto;

		if ((source_port == 0) || source_port >= 32 ||
		    !(ctx->lan_port_mask & BIT(source_port)) ||
		    zx279133_is_pon_hw_port(eth, source_port) ||
		    (READ_ONCE(eth->multi_wan_ports) & BIT(source_port))) {
			zx279133_tun_diag_hit(eth, diag_probe, 6);
			return false;
		}
		if (source_port == eth->primary_hw_port)
			rx_ndev = eth->ndev;
		else if (source_port == 4)
			rx_ndev = eth->phys_ports[0].ndev;
		else if (source_port == 3)
			rx_ndev = eth->phys_ports[1].ndev;
		else if (source_port == 2)
			rx_ndev = eth->phys_ports[2].ndev;
		else if (source_port == 1)
			rx_ndev = eth->phys_ports[3].ndev;
		if (!rx_ndev || rx_ndev == READ_ONCE(eth->pon_ndev) ||
		    !netif_running(rx_ndev) || len < ETH_HLEN + 28) {
			zx279133_tun_diag_hit(eth, diag_probe, 7);
			return false;
		}
		eth_proto = get_unaligned_be16((const u8 *)data + 12);
		if (eth_proto == ETH_P_IP)
			is_v6 = false;
		else if (eth_proto == ETH_P_IPV6)
			is_v6 = true;
		else {
			zx279133_tun_diag_hit(eth, diag_probe, 8);
			return false;
		}
		meta0_hi = get_unaligned_be16((const u8 *)data + ETH_HLEN);
		l3_offset = ETH_HLEN;
	} else {
		u16 vport = zx279133_idm_rx_lan_vport(word1);

		if (queue >= ZX279133_LAN_RX_QUEUE_COUNT || !vport ||
		    !(ctx->dsa_vport_mask &
		      BIT(vport - ZX279133_LAN_TRANSPORT_VID_MIN)) ||
		    test_bit(vport - ZX279133_LAN_TRANSPORT_VID_MIN,
			     &eth->lan_wan_vports) ||
		    !READ_ONCE(eth->lan_dsa_active) || !eth->lan_ndev ||
		    !netif_running(eth->lan_ndev) || len < 10 + 28) {
			zx279133_tun_diag_hit(eth, diag_probe, 9);
			return false;
		}
		rx_ndev = eth->lan_ndev;
		meta0_hi = (u16)(le32_to_cpu(READ_ONCE(desc->metadata[0])) >> 16);
		l3_offset = 10;
		if ((meta0_hi & 0xf000U) == 0x4000U)
			is_v6 = false;
		else if ((meta0_hi & 0xf000U) == 0x6000U)
			is_v6 = true;
		else {
			u16 eth_proto = get_unaligned_be16((const u8 *)data + 12);

			/* Some DSA RX programs preserve the complete Ethernet frame.
			 * Match the normal skb path, which leaves it intact when the
			 * metadata does not contain a removed L3 prefix. Keep tagged
			 * and unrecognised formats on the normal receive path.
			 */
			if (eth_proto == ETH_P_IP && len >= ETH_HLEN + 28)
				is_v6 = false;
			else if (eth_proto == ETH_P_IPV6 && len >= ETH_HLEN + 48)
				is_v6 = true;
			else {
				zx279133_tun_diag_hit(eth, diag_probe, 10);
				return false;
			}
			meta0_hi = get_unaligned_be16((const u8 *)data + ETH_HLEN);
			l3_offset = ETH_HLEN;
		}
	}

	if (unlikely(is_multicast_ether_addr(data) || !is_valid_ether_addr(data))) {
		zx279133_tun_diag_hit(eth, diag_probe, 11);
		return false;
	}
	if (unlikely(ctx->has_lan_gw_mac &&
		     !ether_addr_equal(data, ctx->lan_gw_mac) &&
		     !ether_addr_equal(data, rx_ndev->dev_addr))) {
		zx279133_tun_diag_hit(eth, diag_probe, 12);
		goto out_maybe_fallback;
	}

	avail_len = len - l3_offset;
	l3_tail = (const u8 *)data + l3_offset + 2;

	if (!is_v6) {
		__be32 saddr_be, daddr_be;
		u16 frag, sport, dport;
		u8 ttl, proto;

		if (unlikely(avail_len < sizeof(struct iphdr) + 8 ||
			     (meta0_hi >> 8) != 0x45U)) {
			zx279133_tun_diag_hit(eth, diag_probe, 13);
			goto out_maybe_fallback;
		}
		ip_len = get_unaligned_be16(l3_tail);
		if (unlikely(ip_len < sizeof(struct iphdr) + 8 ||
			     ip_len > avail_len)) {
			zx279133_tun_diag_hit(eth, diag_probe, 14);
			goto out_maybe_fallback;
		}
		frag = get_unaligned_be16(l3_tail + 4);
		ttl = l3_tail[6];
		proto = l3_tail[7];
		if (unlikely((frag & (IP_MF | IP_OFFSET)) || ttl <= 1 ||
			     (proto != IPPROTO_TCP && proto != IPPROTO_UDP &&
			      !(ctx->route_fib && proto == IPPROTO_ICMP)))) {
			zx279133_tun_diag_hit(eth, diag_probe, 15);
			goto out_maybe_fallback;
		}
		saddr_be = get_unaligned((const __be32 *)(l3_tail + 10));
		daddr_be = get_unaligned((const __be32 *)(l3_tail + 14));
		if (unlikely((ctx->lan_mask_be &&
			      (daddr_be & ctx->lan_mask_be) == ctx->lan_net_be) ||
			     ipv4_is_multicast(daddr_be) ||
			     ipv4_is_lbcast(daddr_be) ||
			     ipv4_is_loopback(daddr_be) ||
			     ipv4_is_linklocal_169(daddr_be) ||
			     zx279133_idm_tun_is_local_v4(ctx, daddr_be))) {
			zx279133_tun_diag_hit(eth, diag_probe, 16);
			goto out_maybe_fallback;
		}
		if (unlikely(ctx->bypass_ip_cnt &&
			     zx279133_idm_tun_bypass_ip4(ctx, saddr_be,
							 daddr_be))) {
			u64_stats_inc(&stats->rx_tun_bypass_hits);
			zx279133_tun_diag_hit(eth, diag_probe, 17);
			return false;
		}
		payload_len = ip_len - sizeof(struct iphdr);
		if (proto == IPPROTO_TCP) {
			u8 doff;

			if (unlikely(payload_len < sizeof(struct tcphdr))) {
				zx279133_tun_diag_hit(eth, diag_probe, 18);
				goto out_maybe_fallback;
			}
			doff = l3_tail[18 + 12] >> 4;
			if (unlikely(doff < 5 ||
				     (unsigned int)doff * 4 > payload_len)) {
				zx279133_tun_diag_hit(eth, diag_probe, 19);
				goto out_maybe_fallback;
			}
			sport = get_unaligned_be16(l3_tail + 18);
			dport = get_unaligned_be16(l3_tail + 20);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, proto,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				zx279133_tun_diag_hit(eth, diag_probe, 20);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else if (proto == IPPROTO_UDP) {
			u16 uh_len = get_unaligned_be16(l3_tail + 18 + 4);
			u16 uh_check = get_unaligned_be16(l3_tail + 18 + 6);

			if (unlikely(payload_len < sizeof(struct udphdr) ||
				     uh_len != payload_len)) {
				zx279133_tun_diag_hit(eth, diag_probe, 21);
				goto out_maybe_fallback;
			}
			sport = get_unaligned_be16(l3_tail + 18);
			dport = get_unaligned_be16(l3_tail + 20);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, proto,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				zx279133_tun_diag_hit(eth, diag_probe, 22);
				return false;
			}
			csum_valid = (meta3 & ZX279133_PPU_META3_HASH_VALID) &&
				     uh_check != 0;
		} else {
			if (unlikely(payload_len < sizeof(struct icmphdr))) {
				zx279133_tun_diag_hit(eth, diag_probe, 23);
				goto out_maybe_fallback;
			}
			csum_valid = false;
		}
		if (ctx->fakeip_idx >= 0 && ctx->fakeip4_mask_be &&
		    (daddr_be & ctx->fakeip4_mask_be) == ctx->fakeip4_net_be) {
			target_dev = ctx->devs[ctx->fakeip_idx];
		} else if (ctx->route_fib) {
			target_dev = zx279133_idm_tun_lookup_v4(ctx, saddr_be,
								daddr_be);
			if (target_dev)
				route_hit = true;
		}
		if (!target_dev) {
			zx279133_tun_diag_hit(eth, diag_probe, 24);
			goto out_maybe_fallback;
		}
	} else {
		__be64 daddr_hi_be;
		u16 daddr_hi16, sport, dport;
		u8 nexthdr, hop_limit;

		if (unlikely(avail_len < sizeof(struct ipv6hdr) + 8 ||
			     ((meta0_hi >> 12) & 0xfU) != 6U)) {
			zx279133_tun_diag_hit(eth, diag_probe, 25);
			goto out_maybe_fallback;
		}
		payload_len = get_unaligned_be16(l3_tail + 2);
		ip_len = sizeof(struct ipv6hdr) + payload_len;
		if (unlikely(payload_len < 8 || ip_len > avail_len)) {
			zx279133_tun_diag_hit(eth, diag_probe, 26);
			goto out_maybe_fallback;
		}
		nexthdr = l3_tail[4];
		hop_limit = l3_tail[5];
		if (unlikely(hop_limit <= 1 ||
			     (nexthdr != IPPROTO_TCP && nexthdr != IPPROTO_UDP &&
			      !(ctx->route_fib && nexthdr == IPPROTO_ICMPV6)))) {
			zx279133_tun_diag_hit(eth, diag_probe, 27);
			goto out_maybe_fallback;
		}
		daddr_hi_be = get_unaligned((const __be64 *)(l3_tail + 22));
		daddr_hi16 = get_unaligned_be16(l3_tail + 22);
		if (unlikely((daddr_hi16 & 0xff00U) == 0xff00U ||
			     (daddr_hi16 & 0xffc0U) == 0xfe80U ||
			     daddr_hi_be == 0)) {
			zx279133_tun_diag_hit(eth, diag_probe, 28);
			goto out_maybe_fallback;
		}
		if (nexthdr == IPPROTO_TCP) {
			u8 doff;

			if (unlikely(payload_len < sizeof(struct tcphdr))) {
				zx279133_tun_diag_hit(eth, diag_probe, 29);
				goto out_maybe_fallback;
			}
			doff = l3_tail[38 + 12] >> 4;
			if (unlikely(doff < 5 ||
				     (unsigned int)doff * 4 > payload_len)) {
				zx279133_tun_diag_hit(eth, diag_probe, 30);
				goto out_maybe_fallback;
			}
			sport = get_unaligned_be16(l3_tail + 38);
			dport = get_unaligned_be16(l3_tail + 40);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, nexthdr,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				zx279133_tun_diag_hit(eth, diag_probe, 31);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else if (nexthdr == IPPROTO_UDP) {
			u16 uh_len = get_unaligned_be16(l3_tail + 38 + 4);
			u16 uh_check = get_unaligned_be16(l3_tail + 38 + 6);

			if (unlikely(payload_len < sizeof(struct udphdr) ||
				     uh_len != payload_len || !uh_check)) {
				zx279133_tun_diag_hit(eth, diag_probe, 32);
				goto out_maybe_fallback;
			}
			sport = get_unaligned_be16(l3_tail + 38);
			dport = get_unaligned_be16(l3_tail + 40);
			if (unlikely(ctx->bypass_port_cnt &&
				     zx279133_idm_tun_bypass_port(ctx, nexthdr,
								  sport,
								  dport))) {
				u64_stats_inc(&stats->rx_tun_bypass_hits);
				zx279133_tun_diag_hit(eth, diag_probe, 33);
				return false;
			}
			csum_valid = !!(meta3 & ZX279133_PPU_META3_HASH_VALID);
		} else {
			if (unlikely(payload_len < sizeof(struct icmp6hdr))) {
				zx279133_tun_diag_hit(eth, diag_probe, 34);
				goto out_maybe_fallback;
			}
			csum_valid = false;
		}
		if (ctx->fakeip_idx >= 0 && ctx->fakeip6_mask_hi_be &&
		    (daddr_hi_be & ctx->fakeip6_mask_hi_be) ==
		    ctx->fakeip6_net_hi_be) {
			target_dev = ctx->devs[ctx->fakeip_idx];
		} else if (ctx->route_fib) {
			target_dev = zx279133_idm_tun_lookup_v6(ctx, l3_tail + 6,
								l3_tail + 22);
			if (target_dev)
				route_hit = true;
		}
		if (!target_dev) {
			zx279133_tun_diag_hit(eth, diag_probe, 35);
			goto out_maybe_fallback;
		}
	}

	if (unlikely(!zx279133_idm_tun_dev_ok(target_dev) ||
		     ip_len > READ_ONCE(target_dev->mtu))) {
		zx279133_tun_diag_hit(eth, diag_probe, 36);
		goto fallback;
	}

	hard_start = page_address(page);
	l3_ptr = (u8 *)data + l3_offset;
	headroom = l3_ptr - hard_start;
	if (unlikely(headroom < (int)(sizeof(struct xdp_frame) + sizeof(u32)) ||
		     l3_ptr + ip_len >
		     hard_start + ZX279133_RX_PAGE_SIZE -
		     SKB_DATA_ALIGN(sizeof(struct skb_shared_info)))) {
		zx279133_tun_diag_hit(eth, diag_probe, 37);
		goto fallback;
	}

	/* Safe point of no return: commit 2B L3 header (SR1010) and decrement TTL. */
	if (!eth->multi_port_mode)
		put_unaligned_be16(meta0_hi, l3_ptr);
	if (!is_v6) {
		u32 check = get_unaligned_be16(l3_ptr + 10);

		check += 0x0100U;
		if (unlikely(check >= 0xffffU))
			check -= 0xffffU;
		l3_ptr[8]--;
		put_unaligned_be16((u16)check, l3_ptr + 10);
	} else {
		l3_ptr[7]--;
	}

	xdp_init_buff(&xdp, ZX279133_RX_PAGE_SIZE,
		      &eth->xdp_rxq[(queue & 7) >> 2]);
	xdp_prepare_buff(&xdp, hard_start, headroom, ip_len, true);
	if (csum_valid && (rx_ndev->features & NETIF_F_RXCSUM)) {
		xdp.data_meta = xdp.data - sizeof(u32);
		put_unaligned(TUN_XDP_META_CSUM_VALID_MAGIC,
			      (u32 *)xdp.data_meta);
		u64_stats_inc(&stats->rx_tun_csum_valid);
	}
	xdpf = xdp_convert_buff_to_frame(&xdp);
	if (unlikely(!xdpf)) {
		zx279133_rx_recycle_page(page);
		zx279133_stats_rx_dropped(eth, rx_ndev);
		zx279133_tun_diag_hit(eth, diag_probe, 38);
		return true;
	}

	dev_sw_netstats_rx_add(rx_ndev, len);
	u64_stats_inc(&stats->rx_tun_xmit_packets);
	u64_stats_add(&stats->rx_tun_xmit_bytes, ip_len);
	if (route_hit)
		u64_stats_inc(&stats->rx_tun_route_hits);
	if (eth->tun_xdp_cnt[secondary] &&
	    eth->tun_xdp_dev[secondary] != target_dev)
		zx279133_idm_tun_flush(eth, secondary, stats);
	eth->tun_xdp_dev[secondary] = target_dev;
	eth->tun_xdp_batch[secondary][eth->tun_xdp_cnt[secondary]++] = xdpf;
	if (eth->tun_xdp_cnt[secondary] == ZX279133_TUN_BATCH_MAX)
		zx279133_idm_tun_flush(eth, secondary, stats);
	zx279133_tun_diag_hit(eth, diag_probe, 39);
	return true;

out_maybe_fallback:
	if (!has_tun_hint) {
		zx279133_tun_diag_hit(eth, diag_probe, 40);
		return false;
	}
fallback:
	u64_stats_inc(&stats->rx_tun_fallbacks);
	zx279133_tun_diag_hit(eth, diag_probe, 41);
	return false;
}

static ssize_t npu_tun_diag_show(struct device *dev,
				 struct device_attribute *attr, char *buf)
{
	struct zx279133_eth *eth = zx279133_eth_from_dev(dev);
	struct zx279133_tun_ctx *ctx;
	unsigned int i;
	ssize_t len;

	if (!eth)
		return -ENODEV;
	rcu_read_lock();
	ctx = rcu_dereference(eth->tun_ctx);
	len = sysfs_emit(buf,
		"version=1 enabled=%u cookie=%s count=%u ctx_devs=%u ctx_dsa_mask=0x%x ctx_lan_mask=0x%x last_queue=%u last_len=%u last_word1=0x%x last_meta0=0x%x last_meta3=0x%x",
		READ_ONCE(zx279133_tun_diag), ZX279133_TUN_DIAG_COOKIE,
		ZX279133_TUN_DIAG_COUNT, ctx ? ctx->dev_count : 0,
		ctx ? ctx->dsa_vport_mask : 0, ctx ? ctx->lan_port_mask : 0,
		READ_ONCE(eth->tun_diag_last_queue), READ_ONCE(eth->tun_diag_last_len),
		READ_ONCE(eth->tun_diag_last_word1),
		READ_ONCE(eth->tun_diag_last_meta0), READ_ONCE(eth->tun_diag_last_meta3));
	rcu_read_unlock();
	for (i = 0; i < ZX279133_TUN_DIAG_COUNT; i++)
		len += sysfs_emit_at(buf, len, " c%u=%lld", i,
				     (long long)atomic64_read(&eth->tun_diag_count[i]));
	len += sysfs_emit_at(buf, len, "\n");
	return len;
}
static DEVICE_ATTR_RO(npu_tun_diag);



struct observation{bool result;struct zx279133_rx_stats stats;int freed,dropped,flushed;unsigned int queued;u8 ttl;};
static long long diag_counts[42];
static struct observation run(int scenario,bool diagnostic){
 struct page p={0};unsigned int offset=scenario==10?4:128;u8 *data=p.data+offset;
 struct net_device lan={.running=true,.mtu=1500,.features=1,.dev_addr={0x98,1,2,3,4,5}},tun={.running=true,.mtu=1500};
 struct zx279133_tun_ctx ctx={.route_fib=true,.dev_count=1,.dsa_vport_mask=1,.has_lan_gw_mac=true,.lan_gw_mac={0x98,1,2,3,4,5},.lan_mask_be=htonl(0xffffff00),.lan_net_be=htonl(0xc0a80500),.fakeip_idx=0,.fakeip4_mask_be=htonl(0xfffe0000),.fakeip4_net_be=htonl(0xc6120000),.devs={&tun}};
 struct zx279133_eth eth={.lan_dsa_active=true,.lan_ndev=&lan,.ndev=&lan,.tun_ctx=&ctx};
 struct zx279133_idm_desc desc={.metadata={0x45000000,0,0,BIT(30)|BIT(31)}};
 struct zx279133_rx_stats stats={0};
 unsigned int iplen=scenario==15?550:45,len=10+iplen,queue=0;u32 word=4<<16;
 memcpy(data,lan.dev_addr,6);data[10]=0x45;put_unaligned_be16(iplen,data+12);data[18]=64;data[19]=17;
 const u8 src[4]={192,168,5,161},dst[4]={198,19,255,254};memcpy(data+22,src,4);memcpy(data+26,dst,4);
 put_unaligned_be16(47110,data+30);put_unaligned_be16(43210,data+32);put_unaligned_be16(iplen-20,data+34);put_unaligned_be16(0xffff,data+36);
 memcpy(data+38,ZX279133_TUN_DIAG_COOKIE,sizeof(ZX279133_TUN_DIAG_COOKIE)-1);
 G_lookup=false;G_bypass=false;G_allocfail=false;G_freed=G_dropped=G_flushed=0;
 zx279133_tun_diag=scenario!=0;
 switch(scenario){
 case 2:desc.metadata[3]=0;break;
 case 3:ctx.dev_count=0;break;
 case 4:ctx.dsa_vport_mask=0;break;
 case 5:data[5]^=1;break;
 case 6:ctx.fakeip_idx=-1;break;
 case 7:ctx.bypass_port_cnt=1;G_bypass=true;break;
 case 8:put_unaligned_be16(8,data+34);break;
 case 9:tun.mtu=20;break;
 case 11:G_allocfail=true;break;
 case 12:put_unaligned_be16(IP_MF,data+16);break;
 case 13:desc.metadata[0]=0x90000000;break;
 case 14:data[38]='X';break;
 case 16:ctx.fakeip_idx=-1;G_lookup=true;break;
 case 17:ctx.fakeip_idx=-1;desc.metadata[3]=BIT(31);break;
 case 18:queue=8;break;
 case 19:ctx.bypass_ip_cnt=1;G_bypass=true;break;
 case 20:eth.tun_xdp_cnt[0]=31;eth.tun_xdp_dev[0]=&tun;break;
 }

 if(scenario>=21){
  memmove(data+14,data+10,iplen);put_unaligned_be16(ETH_P_IP,data+12);len=14+iplen;desc.metadata[0]=0x54;
  if(scenario==22||scenario==23){ctx.fakeip_idx=-1;G_lookup=scenario==22;}
  if(scenario==24){ctx.bypass_port_cnt=1;G_bypass=true;}
  if(scenario==25)put_unaligned_be16(4,data+16);
  if(scenario==26)put_unaligned_be16(0x8100,data+12);
  if(scenario==32)data[22]=1;
  if(scenario==33)data[14]=0x46;
  if(scenario==34)data[14]=0x60;
  if((scenario>=27&&scenario<=31)||scenario==35){
   memset(data+14,0,65);put_unaligned_be16(ETH_P_IPV6,data+12);data[14]=0x60;put_unaligned_be16(25,data+18);data[20]=17;data[21]=64;data[22]=0x24;data[23]=0x0a;data[38]=0xfc;data[39]=1;data[53]=1;
   put_unaligned_be16(47110,data+54);put_unaligned_be16(3478,data+56);put_unaligned_be16(25,data+58);put_unaligned_be16(0xffff,data+60);memcpy(data+62,ZX279133_TUN_DIAG_COOKIE,17);
   ctx.fakeip6_mask_hi_be=~0ULL;memcpy(&ctx.fakeip6_net_hi_be,data+38,8);iplen=65;len=14+iplen;
   if(scenario==28){ctx.fakeip_idx=-1;G_lookup=true;}
   if(scenario==29){ctx.bypass_port_cnt=1;G_bypass=true;}
   if(scenario==30)put_unaligned_be16(0,data+60);
   if(scenario==31)data[21]=1;
   if(scenario==35){memmove(data+12,data+16,iplen-2);len=10+iplen;desc.metadata[0]=0x60000054;}
  }
 }

 bool r;
 if(diagnostic){zx279133_tun_diag_rx(&eth,&ctx,queue,data,len,word,&desc,true,false);r=diagnostic_try_tun(&eth,&ctx,false,queue,&p,data,len,word,&desc,&stats);}
 else r=original_try_tun(&eth,&ctx,false,queue,&p,data,len,word,&desc,&stats);
 for(int i=0;i<42;i++)diag_counts[i]=eth.tun_diag_count[i].counter;
 struct observation o={0};o.result=r;o.stats=stats;o.freed=G_freed;o.dropped=G_dropped;o.flushed=G_flushed;o.queued=eth.tun_xdp_cnt[0];o.ttl=data[scenario==35?17:(scenario>=27&&scenario<=31)?21:scenario>=21?22:18];return o;
}
int main(void){
 for(int scenario=0;scenario<=20;scenario++){
  struct observation a=run(scenario,false),b=run(scenario,true);
  if(a.result!=b.result||memcmp(&a.stats,&b.stats,sizeof(a.stats))||a.freed!=b.freed||a.dropped!=b.dropped||a.flushed!=b.flushed||a.queued!=b.queued||a.ttl!=b.ttl){fprintf(stderr,"forwarding differs scenario=%d\n",scenario);return 1;}
  bool counted=scenario!=0&&scenario!=14&&scenario!=15;
  assert(diag_counts[0]==counted);assert(diag_counts[4]==counted);
  if(scenario==1)assert(diag_counts[39]==1);
  if(scenario==2)assert(diag_counts[5]==1);
  if(scenario==4)assert(diag_counts[9]==1);
  if(scenario==5)assert(diag_counts[12]==1);
  if(scenario==6)assert(diag_counts[24]==1&&diag_counts[41]==1);
  if(scenario==7)assert(diag_counts[22]==1);
  if(scenario==11)assert(diag_counts[38]==1&&diag_counts[39]==0);
  if(scenario==16)assert(diag_counts[39]==1&&b.stats.rx_tun_route_hits==1);
  if(scenario==17)assert(diag_counts[24]==1&&diag_counts[40]==1);
 }

 for(int scenario=21;scenario<=35;scenario++){
  struct observation old=run(scenario,false),fixed=run(scenario,true);bool good=scenario==21||scenario==22||scenario==27||scenario==28||scenario==35;
  assert(old.result==(scenario==35));assert(fixed.result==good);
  if(good){assert(fixed.queued==1&&fixed.stats.rx_tun_xmit_packets==1&&fixed.ttl==63);assert(diag_counts[39]==1&&diag_counts[10]==0);}
  else assert(fixed.queued==0);
  if(scenario==22||scenario==28)assert(fixed.stats.rx_tun_route_hits==1);
  if(scenario==23)assert(diag_counts[24]==1);
  if(scenario==24)assert(diag_counts[22]==1);
  if(scenario==29)assert(diag_counts[33]==1);
 }
 printf("FRAME_FIX_TESTS_PASSED legacy_scenarios=21 frame_scenarios=15 production_meta0=0x54 ipv4=1 ipv6=1 runtime_verified=0\n");

 struct zx279133_eth eth={0};struct zx279133_idm_desc desc={.metadata={0,0,0,0xfeedbeef}};u8 packet[80]={0};memcpy(packet+40,ZX279133_TUN_DIAG_COOKIE,17);
 zx279133_tun_diag=true;zx279133_tun_diag_rx(&eth,NULL,7,packet,80,0x123456,&desc,false,true);
 assert(eth.tun_diag_count[0].counter==1&&eth.tun_diag_count[1].counter==1&&eth.tun_diag_count[2].counter==1&&eth.tun_diag_count[3].counter==1);
 assert(eth.tun_diag_last_word1==0x123456&&eth.tun_diag_last_meta3==0xfeedbeef);
 char buf[4096];struct device dev={.eth=&eth};int n=npu_tun_diag_show(&dev,NULL,buf);assert(n>0&&n<4096&&strstr(buf,"c41=0")&&strstr(buf,"last_word1=0x123456"));
 zx279133_tun_diag=false;assert(!zx279133_tun_diag_match(NULL,200));
 printf("DIAG_C_TESTS_PASSED differential_scenarios=21 tagged_only=1 bounded_output=1\n");
 return 0;
}
