prepare_locked() {
	hydrate_reserved_mem || return 1
	if ! generate_runtime_yaml; then
		set_last_error "runtime configuration generation failed (check country CIDRs and GeoSite data)"
		return 1
	fi
	if [ "$CFG_ENABLED" = "1" ]; then
		if [ "$CFG_DNS_HIJACK" = "1" ]; then
			if ! check_flowproxy_conflict; then
				with_fw4_lock remove_fw4_include_files || remove_fw4_include_files
				return 1
			fi
		fi
		ensure_fw4_include_entry
		with_fw4_lock write_fw4_include_files "$CFG_DATAPLANE_MODE" || return 1
		sync_sub_cron auto
	else
		with_fw4_lock remove_fw4_include_files || remove_fw4_include_files
	fi
	return 0
}
