#include <arpa/inet.h>
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
typedef uint32_t u32, __be32;
typedef uint16_t u16;
typedef uint8_t u8;
struct net_device { int id; };
struct zx279133_tun_ctx {
	u32 route_mark, route_table;
	int route_iif;
	__be32 route_src, route_dst, lan_mask_be, lan_net_be;
	u16 route_dport;
	u8 dev_count;
	bool has_lan_gw_mac;
	struct net_device *tun_dev;
};
struct flowi4 {
	__be32 saddr, daddr;
	int flowi4_proto, flowi4_iif;
	u32 flowi4_mark;
	u16 fl4_sport, fl4_dport;
};
struct fib_table { u32 tb_id; };
struct fib_nh_common { struct net_device *dev; };
struct fib_result { unsigned type, prefixlen; struct fib_table *table; struct fib_nh_common *nhc; };
#define FIB_LOOKUP_NOREF 1
#define RTN_UNICAST 1
#define FIB_RES_NHC(r) ((r).nhc)
#define FIB_RES_DEV(r) ((r).nhc->dev)
static int init_net, status, lookups;
static struct flowi4 observed;
static struct fib_result reply;
static int fib_lookup(int *net, struct flowi4 *f, struct fib_result *res, int flags)
{
	assert(net == &init_net && flags == FIB_LOOKUP_NOREF);
	++lookups;
	observed = *f;
	*res = reply;
	return status;
}
#include "marked-lookup.c"
int main(void)
{
	struct net_device tun = {1}, wan = {2};
	struct fib_table good = {10101}, other = {254};
	struct fib_nh_common nh = {&tun}, bad = {&wan};
	const __be32 src = inet_addr("192.168.50.2"), dst = inet_addr("198.51.100.2");
	struct zx279133_tun_ctx ctx = {
		.route_mark = 0x40000, .route_table = 10101, .route_iif = 6,
		.route_src = src, .route_dst = dst, .route_dport = 44001,
		.dev_count = 1, .has_lan_gw_mac = true, .tun_dev = &tun,
		.lan_net_be = inet_addr("192.168.50.0"), .lan_mask_be = inet_addr("255.255.255.0")
	};
	struct zx279133_tun_ctx c;
	struct fib_result ok = {RTN_UNICAST, 32, &good, &nh};
	reply = ok;
#define CALL(c) zx279133_idm_tun_lookup_marked_v4(&(c), src, dst, 45001, 44001, 0)
	assert(CALL(ctx) == &tun);
	assert(lookups == 1 && observed.flowi4_mark == ctx.route_mark &&
	       observed.flowi4_proto == IPPROTO_UDP && observed.flowi4_iif == ctx.route_iif &&
	       observed.fl4_sport == htons(45001) && observed.fl4_dport == htons(44001));
	c = ctx; c.route_mark = 0; assert(!CALL(c));
	c = ctx; c.route_iif = 0; assert(!CALL(c));
	c = ctx; c.lan_mask_be = 0; assert(!CALL(c));
	c = ctx; c.lan_net_be = 0; assert(!CALL(c));
	c = ctx; c.has_lan_gw_mac = false; assert(!CALL(c));
	c = ctx; c.dev_count = 2; assert(!CALL(c));
	c = ctx; c.route_src = inet_addr("192.168.50.3"); assert(!CALL(c));
	c = ctx; c.route_dst = inet_addr("198.51.100.3"); assert(!CALL(c));
	c = ctx; c.route_dport = 44002; assert(!CALL(c));
	assert(!zx279133_idm_tun_lookup_marked_v4(&ctx, src, dst, 53, 44001, 0));
	assert(!zx279133_idm_tun_lookup_marked_v4(&ctx, src, dst, 853, 44001, 0));
	assert(!zx279133_idm_tun_lookup_marked_v4(&ctx, src, dst, 5353, 44001, 0));
	assert(!zx279133_idm_tun_lookup_marked_v4(&ctx, src, dst, 45001, 44001, 0x20));
	assert(lookups == 1);
	status = -1; assert(!CALL(ctx)); status = 0;
	reply.type = 2; assert(!CALL(ctx)); reply = ok;
	reply.nhc = NULL; assert(!CALL(ctx)); reply = ok;
	reply.table = NULL; assert(!CALL(ctx)); reply = ok;
	reply.table = &other; assert(!CALL(ctx)); reply = ok;
	reply.prefixlen = 0; assert(!CALL(ctx)); reply = ok;
	reply.prefixlen = 24; assert(!CALL(ctx)); reply = ok;
	reply.nhc = &bad; assert(!CALL(ctx)); reply = ok;
	assert(CALL(ctx) == &tun);
	assert(lookups == 10);
	puts("PASS: marked IPv4 UDP lookup (mock FIB): positive, gating and fallback cases");
}
