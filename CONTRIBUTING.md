# 贡献指南

时间尺（Eigentime）是面向个人的时间记录与复盘工具：本地优先、零后端、零运行时依赖的单页 PWA。它的价值来自克制——大多数"能加的功能"都不该加。所以本指南的核心不是代码风格，而是一份**"这个改动该不该做"的判断清单**。

维护红线（模块边界、隐私、UI、版本仪式、代码约定）的**唯一真源是 [`CLAUDE.md`](CLAUDE.md)**，本文件不复述、只引用。动手前请先读它。

---

## 该不该加这个改动？

按顺序自问，任一步卡住就停下：

1. **守住产品硬约束吗？** 不破坏 `CLAUDE.md`「产品硬约束（D13）」的四条（首次打开即用、离线照常记录、自动化不悄悄改原始时间线、导出不依赖付费或云端）；记录侧改动按「是否让中位记录耗时逼近 5 秒」裁决。当前状态看 `STATUS.md`。

2. **契合核心模型吗？** 时间尺的骨架是**点存储 + 区间 UX + 4 桶标签（主线 / 维持 / 偏航 / 未记录）+ 本地自然日 00:00 硬边界 + 本地优先**。撞这些前提的想法（时区转换、跨天汇总覆盖每日独立统计、账号、后端）默认不做。

3. **不破铁律吗？** 无运行时依赖 / 无构建 / 原生 ES modules。运行时文件只能相对路径导入本项目模块，禁止引入打包器、框架、npm 运行时依赖。npm 只能放开发期测试工具。

4. **归哪个模块？** 按 `CLAUDE.md`「模块边界」落位；本页不复制模块清单，以免新增模块后两处漂移。

5. **动了运行时文件吗？** 按 `CLAUDE.md`「当前版本」走版本仪式：用 `python3 scripts/bump_version.py <major.minor.patch>` 联动六处锚点，手写 CHANGELOG；增减资产时同步缓存与审计清单。纯文档改动不升运行时版本。

6. **测过吗？** 见下。

如果一个改动过不了第 1、2、3 步，正确做法通常是**记进 `docs/decisions.md` 或 `docs/roadmap.md` 然后不做**，而不是实现它。

---

## 改动自测清单

每次改完，提交前至少跑全以下检查（等价于 `CLAUDE.md`「改动自测清单」）：

```bash
python3 scripts/project_audit.py       # 版本 / 缓存 / 图标 / tooltip / icon / 隐私红线
python3 scripts/confirm_logic_smoke.py # 真实 ES modules 压测长段确认、4 桶统计、日边界
npm run typecheck                      # 纯逻辑模块的 JSDoc 类型检查
npm run test:ui                        # 响应式 UI smoke（Playwright）
git diff --check                       # 行尾空白 / 冲突标记
```

Linux 或 WSL（Windows 的 Linux 子系统）上，若宿主网络频繁变化导致 Chromium 启动中断，可手动执行 `python3 scripts/test_ui_isolated.py`。它在独立的临时网络中运行同一套 `npm run test:ui`，仅使用本机资源，关闭重试，总时限 30 分钟，报告写到 `test-results/isolated/report.json`。可追加测试文件路径做定向排查。需已装测试依赖和浏览器，系统提供 `unshare`、`ip` 并允许普通用户创建用户及网络命名空间。由普通用户运行，不用 sudo。隔离不可用时会报错退出，常规测试命令仍可独立使用。见 [P41](docs/postmortems.md#p41--网络地址变化打断本地-chromium-模块加载2026-12-13)。

改了统计或日边界，务必在 `scripts/confirm_logic_smoke.py` 补用例；改了布局或 sheet，务必在 `tests/` 补 UI smoke。真机相关的行为（iOS 键盘、visualViewport、PWA 更新）无法在 headless 稳定复现，按下面的「本地真机调试」手验，并在 `docs/postmortems.md` 记根因与验证方式。

提交/推送前还需：`git status --short` 确认没有真实记录、真实截图、导出的 `timelog-*.json`、Playwright 结果或本机临时文件混入。隐私红线见 `CLAUDE.md`。

---

## 本地真机调试

WSL2 用 NAT，手机和 Windows 不在同一网段，**iPhone 无法直接访问 WSL 里起的服务**。两条可行路径：

### A. 纯 HTTP，测交互（不含 SW / PWA）

从 **Windows PowerShell**（不是 WSL）在项目目录起静态 server：

```powershell
cd D:\dev\time-logger
python -m http.server 8000
```

查本机 LAN IP（`ipconfig` 里的 IPv4，例如 `192.168.x.x`），iPhone 同 Wi-Fi 打开 `http://<Windows-LAN-IP>:8000`。首次可能要在 Windows 防火墙放行 Python。

这条能测布局、表单、键盘、滚轮等**交互**，但纯 HTTP 下 Service Worker 不注册，**测不了离线缓存和 PWA 更新链路**。

### B. HTTPS 隧道，测 SW / PWA

SW 需要安全上下文。用隧道把本地 server 暴露成 HTTPS：

```powershell
# 先按 A 起本地 server，再另开一个窗口
cloudflared tunnel --url http://localhost:8000
# 或 ngrok http 8000
```

用隧道给出的 `https://…` 地址在 iPhone 打开，即可测 SW 注册、离线可用和「更新应用」提示（改 `index.html` 后升 CACHE 号，旧页面应提示更新，点后加载新版且本机 `localStorage['timelog.v1']` 保留）。

### 为什么不用 WSL 起服务给手机

WSL2 端口默认只在 Windows 本机可达，手机访问 WSL IP 会超时。要么用上面从 Windows 侧起服务，要么配 `netsh portproxy`——但从 Windows 直接起 `python -m http.server` 更省事。

---

## 提交与发布

发布拓扑、tag 与 GitHub Release 的要求只写在 `CLAUDE.md`「开发与维护红线」和「提交与推送前红线」，本页不复述。除非明确要求，不把无关重构、真实数据或工作区外文件混进同一个提交。

## 许可证

本项目以 **AGPL-3.0-or-later** 授权（见 [`LICENSE`](LICENSE)）。完整的许可立场、双许可保留与贡献者授权条款见 [`LICENSING.md`](LICENSING.md)——**提交贡献前请读它**。

一句话版：提交贡献即表示 ① 你是作者或有权提交；② 贡献以 AGPL-3.0-or-later 向公众授权；③ 你另行授予著作权人「以其它条款（含商业）再许可你的贡献」的永久非独占权利（这条是应用商店分发的前提，理由见 `LICENSING.md` §3）。不接受第 ③ 条也没关系，在 PR 里说明即可。如需商业授权，通过 <https://github.com/wowayou/time-logger> 联系。
