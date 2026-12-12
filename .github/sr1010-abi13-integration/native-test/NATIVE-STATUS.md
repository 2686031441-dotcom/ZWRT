# Native ABI13 continuation

The two supplied modules match the original ABI13 hashes. The first combined
attempt reached the Linux initramfs but stopped before Prism was launched:
`nf_defrag_ipv4: exports duplicate symbol ... (owned by kernel)`.

The only supplied QEMU Image (from runtime 04-01) has TUN and several
netfilter components built into the kernel. It is not the modular-TUN Image
used by the original ABI13 module-based harness. Do not skip module failures,
try to replace built-in TUN, or claim that the missing native join marker is
evidence against the newly compiled core.

The user subsequently supplied the Image copied from the original ABI13 build
directory. Its supplied checksum was verified as
`e96568f8199a9d1ab4f6924d500d6a28176c17ef074009a24e26b4a300584f65`.
It is pinned in fixture commit `5fff8ce7bfbbe5829114ce2b74d75731d34d34f9`.
The original ABI13 archive had no Image hash; this is a newly verified input,
not an independently established historical hash match.

Cloud run 48977140107 contains this failed attempt and its serial record.
Push builds now continue the native test with that modular-TUN Image after
the independent core tests and ARM64 compilation. Neither build is suitable
for the physical router.

The new native harness combines the existing ABI13 full-read/outbound test
with native refusals for full PUT, partial PATCH, rule toggle, manual select,
DELETE clear and delay-induced clear. Those new combined native cases have
not passed yet. The trusted publisher is still a laboratory fixture.
