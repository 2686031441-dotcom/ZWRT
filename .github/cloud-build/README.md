# SR1010 Max next 云编译

本仓库的日常分支和官方构建源均用 `next`。旧 `master` 只作历史归档；不要选它手动运行旧的构建或发布流程。

## 自动与手动构建

- 将本 Fork 的默认分支切到 `next` 后，**Build SR1010 Max - Official** 每天北京时间 **03:00** 自动运行（UTC 前一天 19:00，`0 19 * * *`）。GitHub 调度可能延迟；任务排队，不中止在跑构建。
- 定时构建读取 `scheduled-inputs.json`，保留 Prism、官方固件更新插件、sysupgrade 与 initramfs 救援镜像，4 线程编译，并复用下载缓存和编译缓存；不继承上一次手动选项。
- 手动运行：进入 **Actions → Build SR1010 Max - Official → Run workflow**，选择 `next` 并按需勾选插件。原有插件默认值不变；ccache 默认开启，可单独关闭。
- 普通构建控制文件改动推送到 `next` 只运行自检；只有定时、手动或符合路径过滤且提交信息含 `[build-firmware]` 的 `next` 推送才进行完整构建。
- 仍保留官方机型默认的 USB 存储/自动挂载、SFTP、WireGuard 和 IPv6 隧道。在实际配置和设备 manifest 中核对，缺失即失败。

## 每次执行

1. 检查分支门禁、脚本语法、选包和镜像核验逻辑。
2. 读取 `fxfall/ZWRT` 官方 `next`，把快照同步到本 Fork 的 `next`。若 `next` 尚未设为默认分支，在同步前停止。保留 `.github/workflows` 与云编译控制目录；普通推送遇到并发冲突即停止，不强推。
3. 在独立目录检出确切的官方提交和完整历史，核对 feeds 固定提交，再解析配置、下载源码并编译；不叠加以前的本地运行补丁。
4. 按同一机型的编译产物 profile 校验实际文件名、SHA256、fwtool CRC、tar、内核封装、FIT、设备树和分区、SquashFS、软件包清单与 ABI。不接受缺失或歧义文件。
5. 复核保留组件与版本号，生成固件和版本化更新文件，在 **Actions / Artifacts** 保存通过核验的固件、`SHA256SUMS`、构建来源和日志（保留 14 天）；失败则保留现有诊断记录。

## 发布与升级

构建仍只生成并核验 Artifacts。独立的 **Publish verified SR1010 Max firmware** 在成功的 `next` 构建完成后执行：只读任务重新核对来源、镜像、配置、SHA256 和软件包；随后最小写权限任务把所有附件上传到新的私有草稿，核对 GitHub 大小与 SHA256 后，才一次公开新版本并设为 Latest。

后台更新读取本仓库的 `releases/latest`，不依赖固定标签。每次发布采用独立内部标签 `sr1010-max-next-构建ID-尝试次数`，对外始终是最新已验证版本；不会逐项覆盖正在使用的旧附件。新 Latest 完整确认后清理此前由此发布器创建的旧版本；失败不清理旧版本，不改变旧附件。其他项目、历史手工版本和未完成草稿均不自动删除。旧 `publish-release.sh` 仍禁止执行。

每天北京时间 03:00 构建成功后自动发布；GitHub 定时任务可能排队或延迟。后台只自动检查，刷入仍由用户确认。没有更新时显示已是当前版本；无 Release 时 GitHub 返回 404，不代表路由器代理失效。

手动重试发布：Actions → Publish verified SR1010 Max firmware → Run workflow，选择 `next` 并填入成功构建的 Run ID。更旧固件或同计数不同源码会被拒绝。新流程首次推送时复用 2026-12-17 的成功构建 `49944638201`，不重新编译。

离线检查不能代替路由器上的 `sysupgrade -T`、实机启动、网口、Prism 或 NPU 验收。本流程不连接或刷写路由器。已有产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验。

## 编译缓存

每日和手动构建默认启用 ccache，同时选择 `CONFIG_DEVEL=y`、`CONFIG_CCACHE=y`，并在 defconfig 后核验。与 AV5 共用 `zwrt-ccache-v1-<runner.os>-zte-zx279133-` 恢复前缀、源码根目录 `.ccache` 和 2 GiB 容量；每次保存追加 run ID 与 attempt，以保存本轮新增内容。恢复在源码检出之后执行。

采用 `CCACHE_COMPILERCHECK=content` 和空的 `CCACHE_SLOPPINESS`；不放宽时间宏等检查，也不为缓存开启 all_kmods。相同编译器内容、源码和选项才可能复用；机型配置、头文件、编译器或选项不同的部分会重新编译。共享缓存不等于共享工具链、build_dir 或成品固件，两个机型继续独立配置、核验和发布。

GitHub 的缓存恢复与编译命中率是两件事：唯一保存键通常显示非精确命中，但仍可按前缀恢复旧缓存。真实 Hits/Misses 由实际使用的 ccache 二进制统计，保存为构建记录中的 `ccache-stats.txt`、`ccache-counters.txt`、`ccache-config.txt` 并显示于任务摘要。第一次、缓存淘汰、并行任务各自保存不同增量时，命中率可能较低；不承诺固定加速比例。成功任务自动保存，失败保留上一份可用缓存。

`dl` 下载缓存仍独立复用；不复用本地 WSL 编译目录。Runner 编译前至少需 35 GiB 实际剩余空间，编译最多 350 分钟。

