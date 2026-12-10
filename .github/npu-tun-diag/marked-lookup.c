/* A lookup mark is not a proxy decision. V1 only admits an explicitly
 * opted-in client, fixed IPv4 destination and high UDP destination port.
 * Require the exact /32 from the dedicated table and the bound TUN.
 */
static struct net_device *
zx279133_idm_tun_lookup_marked_v4(const struct zx279133_tun_ctx *ctx,
					 __be32 saddr, __be32 daddr,
					 u16 sport, u16 dport, u8 tos)
{
	struct flowi4 fl4 = {
		.saddr = saddr,
		.daddr = daddr,
		.flowi4_proto = IPPROTO_UDP,
		.fl4_sport = htons(sport),
		.fl4_dport = htons(dport),
	};
	struct fib_result res = {};

	if (!ctx->route_mark || !ctx->route_iif || !ctx->lan_mask_be ||
	    !ctx->has_lan_gw_mac || ctx->dev_count != 1 ||
	    saddr != ctx->route_src || daddr != ctx->route_dst ||
	    dport != ctx->route_dport || (saddr & ctx->lan_mask_be) != ctx->lan_net_be ||
	    !sport || sport == 53 || sport == 853 || sport == 5353 || (tos & 0xfc))
		return NULL;

	fl4.flowi4_iif = ctx->route_iif;
	fl4.flowi4_mark = ctx->route_mark;
	if (fib_lookup(&init_net, &fl4, &res, FIB_LOOKUP_NOREF) ||
	    res.type != RTN_UNICAST || !FIB_RES_NHC(res) || !res.table ||
	    res.table->tb_id != ctx->route_table || res.prefixlen != 32 ||
	    FIB_RES_DEV(res) != ctx->tun_dev)
		return NULL;

	return ctx->tun_dev;
}

