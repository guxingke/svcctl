# svcctl

macOS launchd 服务的集中式管理工具。用一份 YAML 描述所有 LaunchDaemon，统一同步、启停、查看日志。

## 特性

- 一份 `services.yaml` 管理所有 system-level launchd 服务
- 支持 `scope: agent`：作为当前用户的 LaunchAgent 运行在登录会话内（可访问钥匙串，无需 sudo）
- 支持两种服务形态：
  - **daemon**：常驻进程，由 launchd 直接拉起
  - **oneshot**：一次性 up/down 命令对（自动包装成常驻 wrapper）
- `sync` 自动生成 plist 并写入 `/Library/LaunchDaemons`（agent 写入 `~/Library/LaunchAgents`）
- `clean` 清理配置中已删除但仍残留的 plist
- 内置 zsh 补全（命令 + 服务名感知）

## 依赖

- macOS
- [Bun](https://bun.sh) ≥ 1.0
- `/opt/homebrew/bin/bash`（oneshot wrapper 使用）

## 安装

```sh
bun install
```

可选：把 `svcctl` 链到 `PATH` 上：

```sh
ln -s "$(pwd)/src/cli.ts" /opt/homebrew/bin/svcctl
chmod +x src/cli.ts
```

或直接用 `bun run src/cli.ts <command>`。

## 配置

复制示例文件，按需修改：

```sh
mkdir -p ~/.config/svcctl
cp services.yaml.example ~/.config/svcctl/services.yaml
```

### 配置路径解析顺序

1. `$SVCCTL_CONFIG`（环境变量，绝对路径优先）
2. `$XDG_CONFIG_HOME/svcctl/services.yaml`（默认 `~/.config/svcctl/services.yaml`）
3. 项目根目录 `services.yaml`（兜底，便于本地调试）

### 配置示例

```yaml
services:
  # daemon：常驻进程
  tailscale:
    command: /opt/homebrew/opt/tailscale/bin/tailscaled
    keep_alive: true        # 退出后是否自动重启，默认 true
    run_at_load: true       # 加载时是否立即启动，默认 true
    log: /opt/homebrew/var/log/tailscaled.log
    env:                    # 可选，注入环境变量
      FOO: bar

  # oneshot：up 启动 / down 停止，不常驻
  wireguard:
    up:   /opt/homebrew/bin/wg-quick up   /opt/homebrew/etc/wg0.conf
    down: /opt/homebrew/bin/wg-quick down /opt/homebrew/etc/wg0.conf
    run_at_load: true
    log: /var/log/svcctl-wireguard.log

  # 以普通用户身份运行（避免 root 写入用户家目录引发 owner 错位）
  cc-viz:
    command: /Users/gxk/.bun/bin/bun run /Users/gxk/.local/share/cc-viz/server.ts
    user: gxk
    log: /Users/gxk/Library/Logs/cc-viz.log
    env:
      HOME: /Users/gxk
      CC_VIZ_TOKEN: replace-me
      NO_CSS_WATCH: "1"

  # agent：当前用户的 LaunchAgent，运行在登录会话内（需要钥匙串的服务用这个）
  hapi-runner:
    scope: agent
    command: /opt/homebrew/bin/hapi runner start-sync
    log: /Users/gxk/Library/Logs/hapi/runner.log
```

字段说明：

| 字段          | 适用              | 说明                                              |
| ------------- | ----------------- | ------------------------------------------------- |
| `command`     | daemon            | 可执行命令（含参数，按空白分词）                  |
| `up` / `down` | oneshot           | 启动 / 停止命令（成对出现，由 wrapper 包装）      |
| `keep_alive`  | daemon            | launchd 的 `KeepAlive`，默认 `true`               |
| `run_at_load` | 两者              | launchd 的 `RunAtLoad`，默认 `true`               |
| `log`         | 两者              | 标准输出 / 错误重定向路径                         |
| `env`         | 两者              | 注入到服务的环境变量（合并默认 `PATH`）           |
| `user`        | 两者              | 以指定用户身份运行（plist 的 `UserName`），缺省以 root 运行。需要访问该用户 `$HOME` 的服务务必填写。 |
| `scope`       | 两者              | `system`（默认，LaunchDaemon，`system` 域）或 `agent`（当前用户的 LaunchAgent，`gui/<uid>` 域）。`agent` 不能与 `user` 同用。 |

> `user` 只改变运行身份：进程仍在 `system` 域、登录会话之外，读不到登录钥匙串（例如 Claude Code 的登录凭据）。需要钥匙串的服务请用 `scope: agent`；它只在用户登录后运行。

> oneshot 服务通过 `wrappers/<name>.sh` 脚本包装：执行 `up` 后阻塞，收到 `SIGTERM`/`SIGINT` 时执行 `down` 退出。`wrappers/` 目录由 `sync` 自动生成且被 git 忽略。

## 命令

```
svcctl sync              对比配置与系统状态，按需 install / update / reload；unchanged 服务不受影响
svcctl status            查看所有服务状态（loaded / running / pid / 上次退出码）
svcctl start    <name>   bootstrap 并启动服务
svcctl stop     <name>   停止并 unload 服务
svcctl restart  <name>   先 stop 再 start
svcctl logs     <name>   tail -f 服务日志
svcctl clean             移除配置中已删除但仍存在的 plist
```

`sync`、`clean`、`logs` 等命令需要 `sudo` 权限（写 `/Library/LaunchDaemons`、读 root 拥有的日志），运行时会按需弹出密码提示。`scope: agent` 的服务只操作当前用户的 `gui/<uid>` 域，不需要 sudo。

所有 plist 的 `Label` 形如 `dev.svcctl.<name>`，便于和系统其他服务区分。

## Shell 补全（zsh）

```sh
svcctl _completion zsh > "${fpath[1]}/_svcctl"
# 或写入 ~/.zsh/completions/_svcctl 后 reload
```

补全会感知服务状态：`start` 只补全已停止的、`stop`/`restart` 只补全运行中的。

## 工作目录与生成物

- `services.yaml`（本地，`.gitignore`）— 实际配置
- `services.yaml.example` — 模板，提交进仓库
- `wrappers/`（生成，`.gitignore`）— oneshot 服务的 bash 包装脚本
- `/Library/LaunchDaemons/dev.svcctl.<name>.plist` — 实际安装的 plist（系统位置）
- `~/Library/LaunchAgents/dev.svcctl.<name>.plist` — `scope: agent` 服务的 plist（用户位置）

## 卸载某个服务

1. 从 `services.yaml` 删除对应条目
2. `svcctl clean`

`clean` 会自动 `bootout` + `rm` 对应 plist，不需要手工 launchctl。

把服务改到另一个 `scope` 时，先 `svcctl clean`（移除旧位置的 plist），再 `svcctl sync`。
