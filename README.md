# Dmslau/dsh-Go

基于 [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go) **2.3.0（commit `6887ed0`）** 的个人修改版。

这个仓库的主要目的只有一个：**让 iOS 端内置的 Alpine Linux 环境系统盘默认可写**，减少平时叫 AI 操作任务时反复弹出的系统写入审批。

上游完整功能说明、多语言文档和架构说明仍在 `docs/`，许可证为 AGPL-3.0（见 `LICENSE`）。

## 本仓库改了什么

- **iOS Linux 系统盘默认可写**
  - `workspace-write` / `danger-full-access` 策略下自动签发 root 写入票据，不再每次写系统盘都请求 `linux_root_write` 批准；
  - `read-only` 模式下系统盘保持只读；
  - Linux 环境处于 suspended（暂停）状态时仍拒绝写入；
  - 仍只向 App 开放 `/workspace` 和 `/tmp` 两个挂载点，不放开 `mount`、额外挂载目录或任意 argv。
- **相关运行时与测试**
  - 重写 `runtime/ios/guest/root-grants.mjs`，移除 `linux_root_write` 审批参数与调用；
  - 更新 `bootstrap.mjs`、`suspended.mjs`、`provider.mjs`、`tooling/ios/guest-specialization.py`；
  - 更新 root grant 单测、iOS guest runtime 测试夹具与模拟器 guest 冒烟场景（`rootwrite`、`rootpersist`、`rootfull`）。
- **文案与指南**
  - 同步 6 种语言的 `iosLinuxIntro` 提示文案；
  - 更新中英文引擎宿主指南及 `app/assets/skills/dsh-go-guide` 生成文件。
- **重装兜底不变**
  - 容器损坏时仍可通过重装 Linux 环境恢复：删除旧 rootfs 后重新下载安装 Alpine minirootfs；
  - `/workspace` 和工作区文件在宿主侧，不受影响。

## iOS 构建

- 仓库 `main` 每次推送会自动运行 GitHub Actions 的 `iOS compile` 工作流；
- 未签名 IPA 产物名为 `DSH-Go-unsigned.ipa`，在对应 Actions 运行的 `ios-unsigned-ipa` artifact 中（保留 14 天）；
- 最近验证运行：`52751136842`：
  - `compile`、`phone-protocol` 成功；
  - 模拟器 guest 冒烟 `PASS`（12 个审批场景，含 `rootwrite` / `rootpersist` / `rootfull`）；
  - `engine` 的 pet overlay 截屏编译步骤为上游 2.3.0 既有失败，不影响后面的归档步骤，IPA 仍会生成。
- 产物为未签名包，需要在本地自行重签后安装。

## 说明

- 远端：`origin` 指向本仓库，`upstream` 指向官方 `ccch1mneyyy/dsh-Go`；
- 本仓库基线固定在 2.3.0（`6887ed0`），不跟随上游 2.3.1+ 的后续提交；
- 上游 CI 的 `Runtime, bridge and memory replay` 等既有失败与本仓库的 iOS 改动无关。
