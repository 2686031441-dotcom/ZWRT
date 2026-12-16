# SR1010 Max next 云编译

本仓库的日常分支和官方构建源均用 `next`。旧 `master` 只作历史归档；不要选它手动运行旧的构建或发布流程。

## 自动与手动构建

- 将本 Fork 的默认分支切到 `next` 后，**Build SR1010 Max - Official** 每天北京时间 **03:00** 自动运行（UTC 前一天 19:00，`0 19 * * *`）。GitHub 调度可能延迟；任务排队，不中止在跑构建。
- 定时构建读取 `scheduled-inputs.json`，保留 Prism、官方固件更新插件、sysupgrade 与 initramfs 救援镜像，4 线程编译，并复用上游下载缓存；不继承上一次手动选项。
- 手动运行：进入 **Actions → Build SR1010 Max - Official → Run workflow**，选择 `next` 并按需勾选插件。手动默认值不变。
- 普通构建控制文件改动推送到 `next` 只运行自检；只有定时、手动或符合路径过滤且提交信息含 `[build-firmware]` 的 `next` 推送才进行完整构建。
- 仍保留官方机型默认的 USB 存储/自动挂载、SFTP、WireGuard 和 IPv6 隧道。在实际配置和设备 manifest 中核对，缺失即失败。

## 每次执行

1. 检查分支门禁、脚本语法、选包和镜像核验逻辑。
2. 读取 `fxfall/ZWRT` 官方 `next`，把快照同步到本 Fork 的 `next`。若 `next` 尚未设为默认分支，在同步前停止。保留 `.github/workflows` 与云编译控制目录；普通推送遇到并发冲突即停止，不强推。
3. 在独立目录检出确切的官方提交和完整历史，核对 feeds 固定提交，再解析配置、下载源码并编译；不叠加以前的本地运行补丁。
4. 按同一机型的编译产物 profile 校验实际文件名、SHA256、fwtool CRC、tar、内核封装、FIT、设备树和分区、SquashFS、软件包清单与 ABI。不接受缺失或歧义文件。
5. 复核保留组件与版本号，生成固件和版本化更新文件，在 **Actions / Artifacts** 保存通过核验的固件、`SHA256SUMS`、构建来源和日志（保留 14 天）；失败则保留现有诊断记录。

## 发布与升级

**自动滚动 Release 暂停。** 旧脚本逐项覆盖附件，可能在新包完整验证前损坏旧包。`next` 的定时及手动流程只写构建产物，不创建 Release、不覆盖现有 Release 或标签。GitHub 固件更新插件仍保留原更新渠道设置，但 Artifacts 不会自动成为插件的可用更新。恢复发布的验收条件见 [Release 迁移方案](RELEASE-RESUME.md)。

离线检查不能代替路由器上的 `sysupgrade -T`、实机启动、网口、Prism 或 NPU 验收。本流程不连接或刷写路由器。已有产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验。

仅复用 `dl` 源码下载缓存；不复用 build_dir、工具链或本地 WSL 编译结果。Runner 编译前至少需 35 GiB 实际剩余空间，编译最多 350 分钟。
