#!/bin/sh
set -eu
cd "$(dirname "$0")"
base="$PWD/fixture"
mkdir -p "$base/etc/prism/geodata" "$base/etc/prism/profiles"
printf 'proxies: []\nrules: []\n' > "$base/etc/prism/profiles/default.yaml"
printf 'fixture-db' > "$base/etc/prism/geodata/GeoSite.dat"
: > "$base/mtd"
run_filter() {
 source_file="$1"; split="$2"
 printf '/etc/prism/geodata/GeoSite.dat\n' > "$base/list"
 (append(){ :; }; . "./$source_file"; PRISM_UPGRADE_ROOT="$base"; PRISM_UPGRADE_IP_COUNTRY_SPLIT="$split"; PRISM_UPGRADE_PROC_MTD="$base/mtd"; PRISM_UPGRADE_ACTIVE_PROFILE=/etc/prism/profiles/default.yaml; prism_filter_conffiles "$base/list")
}
run_filter prism-upgrade-original.sh 1
! grep -Fxq /etc/prism/geodata/GeoSite.dat "$base/list"
run_filter prism-upgrade-fixed.sh 1
grep -Fxq /etc/prism/geodata/GeoSite.dat "$base/list"
run_filter prism-upgrade-fixed.sh 0
! grep -Fxq /etc/prism/geodata/GeoSite.dat "$base/list"
printf 'rules: [GEOSITE,cn,DIRECT]\n' > "$base/etc/prism/profiles/default.yaml"
run_filter prism-upgrade-fixed.sh 0
grep -Fxq /etc/prism/geodata/GeoSite.dat "$base/list"
truncate -s 10485761 "$base/etc/prism/geodata/GeoSite.dat"
run_filter prism-upgrade-fixed.sh 1
! grep -Fxq /etc/prism/geodata/GeoSite.dat "$base/list"
run_prepare() {
 file="$1"; hydrate="$2"; generate="$3"
 rm -f "$base/fw4" "$base/error"
 (hydrate_reserved_mem(){ return "$hydrate"; }; generate_runtime_yaml(){ return "$generate"; }; set_last_error(){ : > "$base/error"; }; check_flowproxy_conflict(){ return 0; }; ensure_fw4_include_entry(){ :; }; write_fw4_include_files(){ : > "$base/fw4"; }; with_fw4_lock(){ "$@"; }; sync_sub_cron(){ :; }; CFG_ENABLED=1; CFG_DNS_HIJACK=1; CFG_DATAPLANE_MODE=hybrid; . "./$file"; if prepare_locked; then exit 0; else exit 1; fi)
}
run_prepare prepare-original.sh 0 1
[ -e "$base/fw4" ]
if run_prepare prepare-fixed.sh 0 1; then exit 1; fi
[ ! -e "$base/fw4" ] && [ -e "$base/error" ]
if run_prepare prepare-fixed.sh 1 0; then exit 1; fi
[ ! -e "$base/fw4" ]
run_prepare prepare-fixed.sh 0 0
[ -e "$base/fw4" ]
echo GEOSITE_FIX_TESTS_PASSED backup_cases=5 prepare_cases=4

# Compile and run the marked lookup policy fixture without router access.
route_test="$(mktemp)"
trap 'rm -f "$route_test"' EXIT
cc -std=gnu11 -Wall -Wextra -Werror test-marked-lookup.c -o "$route_test"
"$route_test"
