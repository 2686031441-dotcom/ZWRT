# AV5 7.3.9 maintenance module

This isolated maintenance branch builds one external `mtd-rw` module and a
standalone, signed APK for the installed AV5 kernel. It neither builds nor
publishes firmware and never connects to the router.

The pinned manifest verifies the original source and all 93 kernel patches,
the recorded kernel configuration and symbols, the prebuilt GCC 14.3.0 /
binutils 2.44 toolchain, and the module source. Only the compiler banner may
change in the kernel configuration. `modules_prepare` is sufficient here
because the original configuration disables module versioning, module signing,
LTO and randomized structures, and the original `Module.symvers` is available.

`package_stage.py` generates an APK with `mkpkg --sign-key` and verifies its
signature, exact kernel dependency, payload paths and root permissions.
The same packaging code is tested before target module compilation, including
rejection of a validly signed package for the wrong kernel.

The 90 minute job timeout is a failure guard, not an estimated build duration.
Only verified source downloads may be restored; no shared cache is saved.
Daily AV5 and SR1010 workflows and their configurations are not changed.
Private signing keys stay in runner temporary storage and are not uploaded.
Failed candidates are explicitly unverified and must not be installed.
