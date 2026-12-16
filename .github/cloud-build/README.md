# SR1010 Max next 云编译

本仓库默认分支 `master` 上的 **Build SR1010 Max - Official** 工作流每天北京时间 **03:00** 自动运行（UTC 前一天 19:00，`0 19 * * *`）。GitHub 定时任务可能延迟；任务相互排队，不中止正在进行的编译。

## 自动与手动构建

- 定时构建使用本目录的 `scheduled-inputs.json`：预装 Prism，保留官方机型默认组件，生成 sysupgrade 和 initramfs 救援镜像，4 线程编译并复用源码下载缓存。
- 定时选项独立保存，不继承上一次手动勾选。修改该 JSON 即可调整后续自动构建。
- 手动运行：进入 **Actions → Build SR1010 Max - Official → Run workflow**，分支选择 `master`，按需勾选插件。手动选项保持原有默认值，构建源同样为 `next`。
- 官方机型默认的 USB 存储/自动挂载、SFTP 等组件随上游设备配置保留，不用复制 AV5 的机型配置。
- 截至 2026-12-16，`next` 和其锁定 feeds 中未找到 `luci-app-fwupdate`；自动配置不选此包。手动勾选不存在的软件包时，解析检查会报错停止。
- 向云编译控制文件推送修改仅运行自检，不会立即完整编译。

## 每次执行

1. 检查脚本语法、选包及镜像核验逻辑。
2. 将 `fxfall/ZWRT` 最新 `next` 普通合并到本 Fork 的 `master`，保留云编译控制文件；冲突或并发推送失败即停止，不强制覆盖。
3. 锁定本次拉取的 `next` 提交，在独立目录检出该官方提交；编译源码不叠加本地补丁。
4. 安装该提交锁定的 feeds，并逐一核对实际提交。
5. 解析配置与依赖、下载源码、完整编译。所选包未生效时立即停止，不静默省略。
6. 核对 SHA256、fwtool CRC、tar 完整性、SR1010 内核封装 CRC、FIT 数据哈希与 ARM64 标识、设备树机型/分区布局、SquashFS 超级块，以及软件包清单、内核版本和 ABI 一致性。
7. 上传校验通过的固件到 Artifacts，并在本仓库 Releases 发布带 `next` 标识的预发布版本。上传完成后才公开 Release；失败时保留 Actions 错误日志及可用的构建记录。

每次定时运行均重新构建，即使上游没有新增提交。`build-provenance.json` 记录上游分支/SHA、工作流 SHA、合并后的仓库 SHA、触发方式及选包。

## 下载与升级

- **Releases**：sysupgrade、initramfs、`SHA256SUMS`、设备 `.manifest`、选包和核验摘要，以及完整 `sr1010-max-build-record.tar.gz`。
- **Actions / Artifacts**：`sr1010-max-official-*` 固件和 `sr1010-max-build-record-*` 记录，保留 14 天。
- Release 标签格式为 `sr1010-max-next-运行ID-尝试次数`，便于追溯和区分重试。`next` 是开发分支，发布为 prerelease，不覆盖稳定版 Latest。
- 构建和发布不连接路由器；设备升级由用户另行触发。仅发布 Release 不会自动给路由器刷机，也不会自动配置网页 OTA 插件。

离线检查不能代替路由器上的 `sysupgrade -T`、实机启动、网口、Prism 运行或 NPU 命中测试。上机前仍需核对设备和升级兼容性。
已有产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验。
官方源码构建不包含本地 Prism 定制规则、订阅、密码和未合并上游的实验性 NPU 补丁；升级时按已有备份/迁移流程保留或恢复定制。

仅复用 `dl` 源码下载缓存；不复用 build_dir、工具链或本地 WSL 编译结果。Runner 编译前至少需 35 GiB 实际剩余空间，编译最多 350 分钟。
