# SR1010 Max next 云编译

本仓库默认分支 `master` 上的 **Build SR1010 Max - Official** 工作流每天北京时间 **03:00** 自动运行（UTC 前一天 19:00，`0 19 * * *`）。GitHub 定时任务可能延迟；任务相互排队，不中止正在进行的编译。

## 自动与手动构建

- 定时构建使用本目录的 `scheduled-inputs.json`：预装 Prism 和官方固件更新插件，保留官方机型默认组件，生成 sysupgrade 和 initramfs 救援镜像，4 线程编译并复用源码下载缓存。
- 定时选项独立保存，不继承上一次手动勾选。修改该 JSON 即可调整后续自动构建。
- 手动运行：进入 **Actions → Build SR1010 Max - Official → Run workflow**，分支选择 `master`，按需勾选插件。手动选项保持原有默认值，构建源同样为 `next`。
- 官方机型默认的 USB 存储/自动挂载、SFTP 等组件随上游设备配置保留，不用复制 AV5 的机型配置。
- 发布前再次核对 USB/自动挂载、SFTP、WireGuard/IPv6 隧道等保留组件的实际配置与设备 manifest，缺失时停止发布。
- `luci-app-fwupdate` 与其依赖 `fwupdate` 均使用官方 `next` 的 `package/utils` 实现。预设检查本构建仓库 `2686031441-dotcom/ZWRT` 的 Releases；自动服务只检查版本，下载/升级需用户操作。
- 向云编译控制文件推送普通修改仅运行自检；提交信息包含 `[build-firmware]` 时会立即完整构建一次，使用与定时任务相同的选包。保留网页手动入口。

## 每次执行

1. 检查脚本语法、选包及镜像核验逻辑。
2. 读取 `fxfall/ZWRT` 最新 `next`，把官方源码快照同步为本 Fork `master` 上的一个普通提交；保留 `.github/workflows` 与云编译控制目录。这样不需要 Actions 内置令牌不具备的上游工作流修改权限；并发推送失败即停止，不强制覆盖远端。
3. 锁定本次拉取的 `next` 提交，在独立目录检出该官方提交及完整提交历史，确保固件版本号可比较；编译源码不叠加以前的本地运行补丁。
4. 安装该提交锁定的 feeds，并逐一核对实际提交。
5. 解析配置与依赖、下载源码、完整编译。所选包未生效时立即停止，不静默省略。
6. 核对 SHA256、fwtool CRC、tar 完整性、SR1010 内核封装 CRC、FIT 数据哈希与 ARM64 标识、设备树机型/分区布局、SquashFS 超级块，以及软件包清单、内核版本和 ABI 一致性。
7. 上传校验通过的固件到 Artifacts，并在本仓库固定 Release `sr1010-max-next` 覆盖发布。新文件全部上传且 GitHub SHA256/大小核对通过后，清理上一版生成的附件并更新 Latest；失败时保留 Actions 错误日志及可用的构建记录。

每次定时运行均重新构建，即使上游没有新增提交。`build-provenance.json` 记录上游分支/SHA、工作流 SHA、合并后的仓库 SHA、触发方式及选包。
发布作为独立 job 读取本次校验通过的固件与记录，便于单独重试发布。更新插件兼容 `rNNNNN-hash`、`r0+NNNNN-hash` 等官方版本号格式。

## 下载与升级

- **Releases**：sysupgrade、initramfs、`SHA256SUMS`、设备 `.manifest`、选包和核验摘要，以及完整 `sr1010-max-build-record.tar.gz`。另提供 `sr1010-max-next-r提交数-提交哈希.bin` 别名和 `update-manifest.json`，供官方 fwupdate 识别版本及校验摘要。
- **Actions / Artifacts**：`sr1010-max-official-*` 固件和 `sr1010-max-build-record-*` 记录，保留 14 天。
- Release 标签固定为 `sr1010-max-next`，常用 sysupgrade/校验文件名不变，成功出新包后覆盖。官方 fwupdate 所需的版本号别名只保留当前一版；版本、上游 SHA 与运行链接保存在发布说明和构建记录中。旧的每次运行单独命名 Release 会在新滚动发布完成后清理。
- `next` 是开发分支；本仓库 Latest 表示最近一次校验通过的每日构建，不代表已经通过实机验证。跳过某一天的固件不影响直接检查/下载最新成功版本；03:00 是开始构建时间。
- 选中固件更新插件时，仅通过固件默认配置层设置本仓库及每日检查，不修改官方插件源码。官方源仓库当前没有 Release 固件，故下载更新指向本构建仓库；源码更新仍来自官方 `next`。
- 构建和发布不连接路由器；设备升级由用户另行触发。保留旧配置升级时，已有 `fwupdate` 仓库设置可能覆盖固件默认值，应在后台核对。

离线检查不能代替路由器上的 `sysupgrade -T`、实机启动、网口、Prism 运行或 NPU 命中测试。上机前仍需核对设备和升级兼容性。
已有产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验。
官方源码构建不包含本地 Prism 定制规则、订阅、密码和未合并上游的实验性 NPU 补丁；升级时按已有备份/迁移流程保留或恢复定制。

仅复用 `dl` 源码下载缓存；不复用 build_dir、工具链或本地 WSL 编译结果。Runner 编译前至少需 35 GiB 实际剩余空间，编译最多 350 分钟。
