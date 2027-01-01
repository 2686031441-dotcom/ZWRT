# SR1010 Max master 云编译

星云 MAX 的定时、手动和显式推送构建均使用 `fxfall/ZWRT` 的 `master` 分支。工作流入口仍在本仓库的 `next`。AV5 使用独立的构建和发布通道。

按上游修复 [#880](https://github.com/fxfall/ZWRT/issues/880) 生成带 Stage-1 版本头的 16 MiB kernel@0x600000 与 106 MiB ubi@0x1600000 合并布局。不要使用第 41 版 raw FIT 升级包。原厂双槽、独立 stage2 或未知布局禁止直接升级。离线校验和内存启动均不能证明断电冷启动成功。

手动和自动构建从同一份 next 控制提交的 package/firmware/zte/flies 取两份已有的通用模板。sr1010-inputs.sh 检查两个 SHA-256 后交给官方 master 的 sr1010-mkfw.py，模板不单独打包。缺少模板或摘要变化时停止，不会将救援镜像作为正式升级包发布。不要提交设备备份。

## 自动与手动构建

定时任务同步后，按星云 Latest 的更新清单摘要、机型、镜像大小、镜像哈希和完整官方提交判断是否已有相同固件。相同时跳过编译和发布，保留现有固件。缺包、摘要变化或出现新提交时继续构建。如果只改变了选包但官方源码未变，需用手动入口重编。AV5 独立判断，不能代替星云的发布记录。

- 将本 Fork 的默认分支切到 `next` 后，**Build SR1010 Max - Official** 每天北京时间 **03:00** 自动运行（UTC 前一天 19:00，`0 19 * * *`）。GitHub 调度可能延迟；任务排队，不中止在跑构建。
- 定时构建读取 `scheduled-inputs.json`，保留 Prism、官方固件更新插件、sysupgrade 与 initramfs 救援镜像，4 线程编译，并复用下载缓存和编译缓存；不继承上一次手动选项。
- 手动运行：进入 **Actions → Build SR1010 Max - Official → Run workflow**，选择 `next`。手动、定时及显式推送构建统一固定保留 Prism 和官方固件更新插件，其余额外插件默认不选；ccache 默认开启，可单独关闭。
- 普通构建控制文件改动推送到 `next` 只运行自检；只有定时、手动或符合路径过滤且提交信息含 `[build-firmware]` 的 `next` 推送才进行完整构建。
- 按 `master` 的机型定义核对 `kmod-nnp`、`nnp-firmware`、`kmod-tun` 、`kmod-dsa` 和 `kmod-zte-rtl8372n`，同时保留 USB 存储/自动挂载、SFTP 和 IPv6 隧道；在配置和实际设备 manifest 中核对，缺失即失败。

## 星云 MAX 预装精简策略

所有构建入口使用 `sr1010-no-sqm-wireguard-userspace-v1`：成品不预装 `luci-app-zte-sqm`、`luci-i18n-zte-sqm-zh-cn`、`sqm-npu-policy`、`npu-qos`、`wireguard-tools`、`luci-proto-wireguard`。不接受通过额外选包重新加入这些组件。

按 ZX279133 官方默认配置保留 `kmod-wireguard` 内核模块，继续精简 WireGuard 的管理界面和工具。

官方平台会强制选择部分上述用户态包，单写 `# CONFIG_PACKAGE_... is not set` 会被 defconfig 恢复。本流程使用官方原生的单设备选择 + per-device rootfs，并在设备附加软件包列表中指定负项，构建源码保持干净。部分组件仍可能被上游规则编译为软件包，但不得预装进星云成品。配置解析后检查排除参数，收集产物和独立发布前再次检查设备 manifest，发现泄漏或缺失必需组件即失败，不发布。

排除清单保存在 `selection.json`、`excluded-packages.txt` 与镜像核验报告中。旧的已验证构建记录继续按原选包要求核验；它们不应被标为已应用这套精简策略。

逐设备 rootfs 仍使用官方既有的 `firewall4`、`ip-full`。同时全局明确选择这两个提供者及必需组件，排除冲突的 `firewall`、`ip-tiny`，防止虚拟依赖先挑选旧提供者、随后设备默认包加入时发生 APK 文件冲突。配置与成品清单均检查这一约束；不修改官方源码或运行中的防火墙。

逐设备模式下，官方通用 `.manifest` 来自 `root.orig`，不代表应用排除项后的星云成品。收集时从已校验的 sysupgrade 成品提取 SquashFS 内的 APK 数据库，以构建工具链的 APK 只读列出实际包，生成机型专用清单。报告将该清单的哈希与成品镜像哈希绑定，发布前再次核对；不会重命名通用清单或绕过精简校验。

仅调整云编译选包，不修改当前路由器的分流、DNS、RTC 防护、节点或主备检测，也不把本地运行补丁放入固件。已有自定义配置仍通过设备的保留配置升级与私有备份恢复；清空配置升级不会自动带回这些本地配置。AV5 配置、发布渠道及共享 ccache 机制不变。

## 每次执行

1. 检查分支门禁、脚本语法、选包和镜像核验逻辑。
2. 读取 `fxfall/ZWRT` 官方 `master`，把快照同步到本 Fork 的 `sr1010-master`。若 `next` 尚未设为默认分支，在同步前停止。保留 `.github/workflows` 与云编译控制目录；普通推送遇到并发冲突即停止，不强推。
3. 在独立目录检出确切的官方提交和完整历史，核对 feeds 固定提交，再解析配置、下载源码并编译；不叠加以前的本地运行补丁。
4. 按同一机型的编译产物 profile 校验实际文件名、SHA256、fwtool CRC、tar、版本头双 CRC、第二阶段和内核 CRC、内层 FIT、设备树和分区、SquashFS、软件包清单与 ABI。不接受缺失或歧义文件。
5. 复核保留组件与版本号，生成固件和版本化更新文件，在 **Actions / Artifacts** 保存通过核验的固件、`SHA256SUMS`、构建来源和日志（保留 14 天）；失败则保留现有诊断记录。

## 发布与升级

构建仍只生成并核验 Artifacts。独立的 **Publish verified SR1010 Max firmware** 在由本仓库 `next` 发起的 `master` 固件成功构建后执行：只读任务重新核对来源、镜像、配置、SHA256 和软件包；随后最小写权限任务把所有附件上传到新的私有草稿，核对 GitHub 大小与 SHA256 后，才一次公开新版本并设为 Latest。

后台更新读取本仓库的 `releases/latest`，不依赖固定标签。每次发布采用独立内部标签 `sr1010-max-next-构建ID-尝试次数`，保留这个标签前缀以兼容 AV5 发布保护检查。星云固件的来源以发布说明与 `build-provenance.json` 的 `official_branch` 和 `source_commit` 为准；不会逐项覆盖正在使用的旧附件。新 Latest 完整确认后清理此前由此发布器创建的旧版本；失败不清理旧版本，不改变旧附件。其他项目、历史手工版本和未完成草稿均不自动删除。旧 `publish-release.sh` 仍禁止执行。

每天北京时间 03:00 构建成功后自动发布；GitHub 定时任务可能排队或延迟。后台只自动检查，刷入仍由用户确认。没有更新时显示已是当前版本；无 Release 时 GitHub 返回 404，不代表路由器代理失效。

手动重试发布：Actions → Publish verified SR1010 Max firmware → Run workflow，选择 `next` 并填入成功构建的 Run ID。更旧固件或同计数不同源码会被拒绝。

离线检查不能代替路由器上的 `sysupgrade -T`、实机启动、网口、Prism 或 NPU 验收。本流程不连接或刷写路由器。已有产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验。

## 编译缓存

每日和手动构建默认启用 ccache，同时选择 `CONFIG_DEVEL=y`、`CONFIG_CCACHE=y`，并在 defconfig 后核验。与 AV5 共用 `zwrt-ccache-v1-<runner.os>-zte-zx279133-` 恢复前缀和源码根目录 `.ccache`。每次保存追加 run ID 与 attempt，以保存本轮新增内容。恢复在源码检出之后执行。

星云编译前设置 `CCACHE_MAXSIZE=0`，同时把恢复的缓存配置写为 `max_size=0`，清除旧快照中的 15 GB 本地上限。实际可用空间仍受运行器磁盘和 GitHub Actions 仓库缓存配额约束。保留磁盘检查，不调整仓库计费或清理其他工作流缓存。

采用 `CCACHE_COMPILERCHECK=content` 和空的 `CCACHE_SLOPPINESS`；不放宽时间宏等检查，也不为缓存开启 all_kmods。相同编译器内容、源码和选项才可能复用；机型配置、头文件、编译器或选项不同的部分会重新编译。共享缓存不等于共享工具链、build_dir 或成品固件，两个机型继续独立配置、核验和发布。

GitHub 的缓存恢复与编译命中率是两件事：唯一保存键通常显示非精确命中，但仍可按前缀恢复旧缓存。真实 Hits/Misses 由实际使用的 ccache 二进制统计，保存为构建记录中的 `ccache-stats.txt`、`ccache-counters.txt`、`ccache-config.txt` 并显示于任务摘要。第一次、缓存淘汰、并行任务各自保存不同增量时，命中率可能较低；不承诺固定加速比例。成功任务自动保存，失败保留上一份可用缓存。

`dl` 下载缓存仍独立复用；不复用本地 WSL 编译目录。Runner 编译前至少需 35 GiB 实际剩余空间，编译最多 350 分钟。


