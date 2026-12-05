# SR1010 Max 官方基线云编译

在 GitHub 网页进入 **Actions → Build SR1010 Max - Official → Run workflow**，选择插件后启动。
运行分支选 `master`。所有下载和编译都在 GitHub 托管 Ubuntu Runner 上完成，不需要本地 Ubuntu 或脚本。

## 选项

- 官方机型默认组件自动保留，包括机型所需驱动和基本 LuCI 界面。
- Prism、mwan3、UPnP、IPTV、固件更新管理、LXC 均可勾选，默认全部不勾选。
- 其他软件包可以填写包名并用空格分隔，例如 `curl luci-app-ddns`。
- 选中的软件包经 `make defconfig` 后若未生效，立即停止并报告，不会静默省略。
- initramfs 救援镜像默认生成；并行数可选 4、2、1。

## 每次执行

1. 检查编译控制文件。
2. 普通合并 `fxfall/ZWRT` 最新 `master` 到本 Fork，保留云编译文件；冲突或并发推送失败即停止，绝不强制覆盖。
3. 固定上游提交，在独立目录中检出该官方提交。源码不叠加本地补丁。
4. 安装该提交锁定的 feeds，并逐一核对实际提交。
5. 生成机型和选包配置，解析依赖，下载源码，完整编译。
6. 核对 SHA256、fwtool CRC、tar 完整性、SR1010 内核封装 CRC、FIT 数据哈希与 ARM64 标识、设备树机型/分区布局、SquashFS 超级块，以及软件包清单、内核版本和 ABI 的一致性。
7. 在 Artifacts 上传固件与编译记录，保留 14 天；失败时仍上传可用诊断记录。

仅复用 `dl` 源码下载缓存；不复用 build_dir、工具链或本地 WSL 编译结果。
Runner 开始编译前至少需要 35 GiB 实际剩余空间；编译任务最多 350 分钟，空间/时间不足会停止。
向云编译控制文件推送修改仅运行自检，不会自动完整编译固件。

## 下载

- `sr1010-max-official-*`：校验通过的 sysupgrade、可选 initramfs、SHA256 和摘要。
- `sr1010-max-build-record-*`：完整配置、选包、上游 SHA、feeds SHA、manifest、镜像核验与日志。

`image-verification.json` 会保存离线检查细节及尚未执行的上机测试项。initramfs 若选中，也会检查 FIT 内的数据哈希和设备树。
离线检查不连接路由器，不运行路由器上的 `sysupgrade -T`，也不能代替实机启动、网口、Prism 运行或 NPU 命中测试。
已有下载产物可用 `node .github/cloud-build/image-integrity.mjs 固件路径 编译记录目录 报告路径` 重新离线核验，无需重新编译。
官方 Prism 不包含本地定制规则；备份与实机升级留到决定刷机时进行。
这些流程不修改当前路由器，不包含订阅、密码或路由器私有配置。
