# 游戏签到与本机调用

游戏签到是用户授权的个人账号操作。不要在公共基准任务或自动同步个人进度时调用。只处理国服游戏道具签到，不执行社区打卡、补签、兑换、点赞、浏览或分享。

## 调用前

- 手动使用左下角「一键签到」。默认勾选当前四款游戏，可在「设置 → 游戏与同步」分别关闭。
- 本机工具的查询和提交均需用户开启同页的「允许本机工具签到」。该开关默认关闭，调用方无权修改。用户关闭后，正在进行的请求可能已发出，后续提交会停止。
- 主窗口可关闭。两个入口由同一个 Windows 用户运行，客户端在本机使用原有加密登录信息，不把凭据、角色编号或平台响应原文交给调用方。

## MCP

已配置本机集成的安装版会刷新 `%APPDATA%\Gtask\codex-integration\launch-gtask-mcp.cmd`。连接这个 stdio 启动器之后可以使用以下工具。客户端更新前已连接的会话需要重新连接。仅指定数据库启动的独立清单服务不提供签到工具。

| 工具 | 行为 |
| --- | --- |
| `get_checkin_status` | 只查询今日状态，不提交签到 |
| `check_in` | 先查后签，已签跳过，提交后回查 |

两个工具都接受空对象 `{}` 或单一参数，例如 `{"gameId":"star-rail"}`。游戏标识为 `genshin`、`star-rail`、`zenless`、`wuthering-waves`。空对象表示设置中勾选的全部游戏。显式指定游戏也不能绕过勾选范围。

## 无窗口命令

当前会话没有挂载 MCP 时，可以在安装目录用 PowerShell 运行下列命令。第一行只读，第二行在用户要求签到时运行，二者无需连续执行。

```powershell
& .\Gtask.exe '--gtask-game-check-in=status' | Out-String
& .\Gtask.exe '--gtask-game-check-in=check-in' | Out-String
```

指定单款游戏时追加逗号和游戏标识，例如 `--gtask-game-check-in=status,zenless`。读取以 `GTASK_CHECK_IN_RESULT=` 开头的 JSON 回执，其中 `report` 对应 MCP 的结构化结果，`error` 表示无法执行整项请求。退出码本身不能证明签到成功。

## 日常任务如何汇报

按 `results` 逐项报告，可以同时有成功和未完成。遇到以下情况，继续其他独立的游戏日常。

- `signed` 表示本次提交后查到已签，`already_signed` 表示原本已签或平台明确返回重复签到。均不代表游戏邮件已经到账。
- `not_signed` 表示查询时未签。`disabled` 表示未参与签到。
- `verification_required` 时该平台停止继续请求。首次绑定、角色不唯一等情况应交由用户在官方平台处理。
- `not_logged_in` 和 `login_expired` 需要用户在「设置 → 账号与数据」登录对应平台。米游社能查到角色时，签到仍可能返回登录失效。同一平台只需登录一次，无需先清除凭据。登录后用 `get_checkin_status` 复查。
- `credential_unavailable` 表示本机无法读取完整登录信息，`network_error` 表示连接失败，`unavailable` 表示无法判定平台结果。这些情况都不能证明登录失效或当天未签。
- `unconfirmed`、调用超时或回执丢失时，只用查询工具核实，避免重复提交。其他错误按实际结果报告，不自动重试。
