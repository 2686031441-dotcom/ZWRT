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
6. 核对 SR1010 Max 元数据、16 MiB 内核/106 MiB UBI 分区限制、软件包清单和 SHA256。
7. 在 Artifacts 上传固件与编译记录，保留 14 天；失败时仍上传可用诊断记录。

仅复用 `dl` 源码下载缓存；不复用 build_dir、工具链或本地 WSL 编译结果。
Runner 开始编译前至少需要 35 GiB 实际剩余空间；编译任务最多 350 分钟，空间/时间不足会停止。
向云编译控制文件推送修改仅运行自检，不会自动完整编译固件。

## 下载

- `sr1010-max-official-*`：校验通过的 sysupgrade、可选 initramfs、SHA256 和摘要。
- `sr1010-max-build-record-*`：完整配置、选包、上游 SHA、feeds SHA、manifest、镜像核验与日志。

编译/镜像检查通过不等于已经完成实机启动或网络测试。官方 Prism 不包含本地定制规则；刷机前保留电脑上的当前配置和恢复材料。
这些流程不修改当前路由器，不包含订阅、密码或路由器私有配置。
