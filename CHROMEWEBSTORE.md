# Chrome Web Store 条目 — dsh-chrome-use

> Last Updated: 2026-12-30
>
> 本文件是 Chrome 应用商店（CWS）条目的唯一事实源：简介、详细描述、权限说明、数据披露、版本历史都以这里为准。更新商店条目前先改这里，再复制到开发者后台。

## 商店地址

https://chromewebstore.google.com/detail/anobmlnjdeahldefeikjdmmnckphpdhc

## Store Listing

**Extension Name**：dsh-chrome-use

**Short Description**：操纵你正在使用的 Chrome：新建或复用已登录标签页，读取页面、点击、填写、拖拽、滚动、截图，查看控制台与网络日志。多个 Agent 会话可同时操作不同标签页，同一标签页自动排队。商店安装，8 位配对码连接，端口固定不变。

**Detailed Description**：

操纵你正在使用的 Chrome 浏览器：让模型读取页面、点击、填写、拖拽页面元素、滚动、截图，新建标签页并分组、关闭本会话打开的标签页，查看控制台与网络日志、按需读取单条响应体及其请求头/响应头（凭据类头部值已脱敏）、查看下载记录，调试浏览器等。多个 Agent 会话可以同时操作不同的标签页，同一标签页会排队执行。扩展从 Chrome 应用商店安装，用 8 位配对码连接；配对码可能含字母，并包含实际端口。

它把 Chrome 接到本机 DeepSeek Harness，不用复制链接，也不用重复登录；首次配对后保存连接凭据，后续自动重连。

能做什么
• 在指定页面点“开始录制”，示范按钮、文本框和下拉框操作，核对步骤后再回放。录制不保存输入值，执行回执保存在配对主机上
• 把分页表格或虚拟滚动列表导出为 JSON、CSV 或 XLSX，报告缺失的行和中断原因
• 在一次操作前后截图，对比像素和控件变化，结合网络请求、控制台错误和测试条件生成本地报告
• 只读出页面变化，分段读取长文和表格，预览局部截图
• 按条件执行多步操作，核对点击和填写结果，断线后不会自动重复提交
• 在后台点击常规按钮和选择下拉选项。需要真实输入时，自动切到目标标签页
• 批量填写独立的文本框，或按顺序填写联动表单和富文本
• 一次上传一个或多个文件
• 等待元素出现、文字出现、网址变化或网络空闲
• 刷新、后退、前进，把标签页切到前台
• 新建标签页并放进同名标签页组；关闭本会话打开的标签页
• 滚动到指定元素，也支持内部滚动容器
• 截取视口、整页或单个元素
• 把页面导出为 PDF
• 按位置点击画布；配合另行授权的桌面端查询飞书多维表格、定位字段、预览追加或更新并核验结果
• 检查飞书工作流和失败日志，预览并在确认后调整每日触发时间
• 读取飞书中国站文档并导出 Markdown。实验性编辑支持在个人库新建文档、追加、段后插入和单段替换，先预览，确认后再写入
• 处理 alert、confirm、prompt 对话框
• 读取页面结构、控制台、JavaScript 错误和网络状态
• 操作开放 Shadow DOM 内的元素

并发与协调
• 多个 Harness 会话（Agent）可以同时操作不同的标签页，读取、等待和截图互不阻塞
• 多个 Harness 进程可以用不同端口同时连接；每个进程独立配对，标签页占用由扩展统一协调
• 同一 Harness 内，同一标签页同一时间只执行一条命令；其他会话申请时按先来后到排队，最多等 10 秒
• 不同 Harness 之间不排队：标签页已被另一个 Harness 占用时立即返回 TAB_OWNED_BY_ANOTHER_HARNESS
• 点击、输入、拖拽、关闭、激活等会切换前台的操作自动排队，避免中途抢走焦点
• 取消或超时后，等扩展确认清理完成才释放占用；超过 8 秒仍未清理会断开连接，避免旧操作影响下一个会话
• 这些锁只协调本插件发出的操作，不能阻止你手动切换页面、其他扩展或网页脚本改变焦点

首次配对后保存连接凭据，后续自动重连。连接后，AI 可以选择所有普通 HTTP(S) 标签页，不需要逐页授权。

调试时 Chrome 会显示调试提示，点击时页面会短暂显示蓝色箭头。扩展弹窗列出每个端口的连接状态，可单独连接或忘记，也可以随时断开全部连接。

使用前需要安装 DeepSeek Harness 和本仓库提供的插件，或用兼容的 MCP 客户端启动本包提供的 stdio 服务。扩展不提供模型服务，不包含模型 API Key。你选择的模型服务可能处理工具返回的网页内容。

**Category**：Developer Tools

**Single Purpose**：为用户配对的本机助手提供 Chrome 页面操作和调试能力。

**Primary Language**：中文（简体）

界面语言：扩展弹窗与 Harness 插件设置页跟随浏览器 / Harness 界面语言自动切换中文或英文，其他语言回退英文；商店条目文字仍为中文（简体）。

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon | 128×128 PNG | ✅ Ready | `extension/icon-128.png` |
| Screenshot 1 | 1280×800 或 640×400 | 🟡 已在商店，仓库无源文件 | — |
| Screenshot 2 | 1280×800 或 640×400 | 🟡 已在商店，仓库无源文件 | — |
| Screenshot 3 | 1280×800 或 640×400 | 🟡 已在商店，仓库无源文件 | — |
| Small Promo Tile | 440×280 | ⬜ Not created | — |
| Marquee Promo Tile | 1400×560 | ⬜ Not created | — |

### Screenshot Notes

0.29.1 的弹窗布局已更新，下次更新商店截图时请重拍第 1 张，展示设置项旁的帮助按钮。

商店已有截图但没入库；下次更新条目时建议重拍，并保持三张：1）弹出窗里的连接状态和配对码输入框；2）一个真实页面上的元素高亮/点击结果；3）多个 Harness 各占一个标签页的标签组。截图不要包含真实业务数据、配对码或个人信息。

## Permissions Justification

| Permission | Type | Justification |
|---|---|---|
| `debugger` | permissions | 核心功能：通过 Chrome DevTools 协议读取页面结构、控制台和网络状态，执行点击、输入、截图等操作。只在用户通过自己的 Harness 请求操作某个标签页时附加；Chrome 会显示“正在调试此浏览器”提示，用户可随时在弹窗断开。 |
| `tabs` | permissions | 列出可用标签页供用户/AI 选择，读取目标页标题和 URL 以确认操作对象、判断标签页是否还能访问。不后台记录浏览历史。 |
| `tabGroups` | permissions | 把 `chrome_open` 新建的标签页放进同名标签页组，方便用户识别和一次性关闭。 |
| `storage` | permissions | 保存配对凭据和自动重连设置，避免每次连接都重新输入配对码。不保存页面内容。 |
| `alarms` | permissions | 在 Harness 重启或连接中断后按固定间隔尝试重连；不用于采集数据。 |
| `downloads` | permissions | 按用户要求列出下载记录，确认文件是否保存成功；不修改下载内容，也不上传文件。 |
| `webNavigation` | permissions | 仅当调试器附加失败、且 Chrome 明确提示页面里存在其他扩展的页面（`chrome-extension://`）时，读取**当前这个标签页**的 frame 列表（URL、frameId、parentFrameId），用于告诉用户是哪个扩展、哪个 frame 拦截了调试。不在其他时机读取，不记录浏览历史。 |
| `contextMenus` | permissions | 只在标签页右键菜单里增加「复制 DSH Chrome Use 引用」一项，方便用户把一个标签页的引用粘到 Harness 对话里。不修改其他菜单，也不读取菜单之外的操作。 |
| `offscreen` | permissions | 复制标签页引用或调用 `chrome_paste` 时，扩展通过不可见的页面访问系统剪贴板。 |
| `clipboardWrite` | permissions | 只把你在右键菜单中选择复制的那条标签页引用写入系统剪贴板。 |
| `clipboardRead` | permissions | 只在调用 `chrome_paste` 时读取文本，粘贴到指定输入框。粘贴回复报告状态和长度，不含原文。目标网页可以读取、显示或发送输入内容。 |

## Privacy & Data Use

### Data Collection

仅在用户要求时录制当前页面的步骤、导出表格或采集诊断证据。工作流中的控件名称、页面路径和选择器可能含业务信息；截图可能含页面上可见的个人数据。结果保存在配对主机上，不自动删除或提交给作者。录制最长 5 分钟，不记录键盘输入内容，用户可以在页面上停止录制。

**Does the extension collect user data?** No（扩展不为作者采集数据；目标网站可接收你授权写入的内容）

扩展默认只连接本机 `127.0.0.1` 上的 Harness。页面文字、标题、URL、截图路径和调试信息会进入 Harness 会话。截图默认保存在本机，指定 `inline=true` 且成功添加附件时，图片也会进入会话。Harness 可能把会话内容发送给你选择的模型提供方。

多维表格功能仅将当前飞书表格地址中的站点、对象、表和视图标识传至已配对宿主。宿主使用独立配置的用户授权向飞书查询、追加和更新记录；记录和预览可进入模型会话。

飞书工作流工具读取已显示的节点和日志，结果可进入模型会话。确认后可通过飞书页面保存每日触发时间，不重跑工作流。

飞书编辑只用于用户授权的中国站页面。Markdown 和明确授权的 PNG/JPEG 图片经配置的桥接连接传到扩展，不自动读取正文中的路径。预览只暂存在扩展内存，限当前标签页使用一次，60 秒后、离开页面或扩展重启时失效。确认应用后，扩展向编辑器发送粘贴事件，飞书可将内容同步到其服务器。扩展会回读页面核对结果，不读写系统剪贴板，不把输入记入插件动作历史。

0.18.0 起，用户可以在弹窗的「进阶：服务器地址」里改连同一内网内的另一台机器的 Harness（例如 Chrome 跑在远程桌面上）。该字段只接受环回和内网地址，域名和公网 IP 会被拒绝；填写后页面内容会以明文 WebSocket 发往该地址，地址由用户自己输入，也可以随时清空回到默认。扩展不内置统计、广告或远程上报。

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No（只按请求读取当前标签页标题/URL） | No | 选择操作对象 | No |
| User activity | 仅按请求记录指定页面的操作步骤 | 仅传给配对主机（可选内网） | 预览、重放及核对执行回执 | No |
| Website content | No（仅本机处理；填写进阶服务器地址后除外） | 默认 No；启用进阶服务器地址时 Yes（只发往用户指定的内网机器） | 读取页面结构、截图、控制台/网络日志 | No（不发给作者或第三方） |
| Clipboard | 复制引用时写入，仅在调用 `chrome_paste` 时读取 | 粘贴回复不含原文，目标网页可以发送输入内容 | 复制标签页引用或按要求粘贴到指定输入框 | 扩展不向作者发送，目标网页可以读取粘贴内容 |

### Data Use Certification

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**：https://github.com/tao1020/dsh-chrome-use/blob/main/PRIVACY.md

（如果商店后台填的是别的托管地址，以后台为准，并同步更新这里。仓库内的 `PRIVACY.md` 是正文来源。）

## Distribution

**Visibility**：Public
**Regions**：All regions

## Developer Info

**Publisher Name**：tao1020

**Contact Email**：见 Chrome Web Store 开发者后台（不在仓库里公开个人邮箱）

**Support URL**：https://github.com/tao1020/dsh-chrome-use/issues

**Homepage URL**：https://github.com/tao1020/dsh-chrome-use

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.36.0 | 2026-12-31 | 宿主按需显示 Chrome 操作说明。扩展仅同步版本号，权限不变。 | 待发布 |
| 0.35.0 | 2026-12-31 | 优先后台填写普通文本框，识别遮挡，诊断飞书工作流并调整每日定时，支持筛选和更新多维表格记录。无新增权限。 | 待发布 |
| 0.34.1 | 2026-12-30 | 适配 DSH 0.4.1-alpha.1 的智能体模式。扩展仅同步版本号，权限不变。 | 待发布 |
| 0.34.0 | 2026-12-28 | 新增画布位置点击和飞书多维表格辅助功能，无新增浏览器权限。 | 待发布 |
| 0.33.0 | 2026-12-27 | 新增飞书图文预览和单次编辑（实验性）、操作录制与回放、执行回执、表格导出和本地测试报告，支持配对的 MCP 客户端。加快长文读取，修复飞书漏读、中文响应乱码、敏感输入回显和页面切换误判。包含 0.32.1 的截图修复。无新增权限。 | 待发布 |
| 0.32.1 | 2026-12-27 | Harness 插件按当前模型处理截图。添加附件失败时保留本地路径。 | 并入 0.33.0（未单独发布） |
| 0.32.0 | 2026-12-25 | 新增飞书 docx/wiki 只读块读取、检索和 Markdown 导出；官方插件管理页“设置”标签复用连接状态、配对与更新检查；包含 0.31.1 对嵌套开放 Shadow DOM 的修复。无新增权限。 | 已上线 |
| 0.31.1 | 2026-12-25 | 修复选择器漏掉嵌套开放 Shadow DOM 内元素的问题。无新增权限。 | 并入 0.32.0（未单独发布） |
| 0.31.0 | 2026-12-24 | 重连失败后同步标签页占用状态，区分窗口失焦与控件失效并返回 `INPUT_DOCUMENT_NOT_FOCUSED`，避免误重试输入；设置页检查更新遇到异常响应时提示“无法识别版本号”。无新增权限。 | 已上线（2026-12-24） |
| 0.30.1 | 2026-12-21 | 修复 `chrome_handoff` 交接说明较长时横幅不显示的问题。无新增权限。 | 待发布 |
| 0.30.0 | 2026-12-19 | 精简页面快照，支持分段读取、局部预览和多步核验，改进断线恢复与输入保护。无新增权限。 | 待发布 |
| 0.29.6 | 2026-12-19 | `chrome_drag` 支持开放 Shadow DOM 内的元素与按文字查找放置区；无新增权限。 | 已上线 |
| 0.29.5 | 2026-12-18 | `chrome_key` 的 meta/ctrl + v/c/x 自动附带粘贴/复制/剪切编辑命令，新增 `command` 参数显式指定；修复 canvas 编辑器里粘贴静默失败；无新增权限。 | 待发布 |
| 0.29.4 | 2026-12-18 | `chrome_hover`、`chrome_scroll_to`、`chrome_screenshot` 的 `selector` 可穿透开放 Shadow DOM，与 wait/content/scrape 一致；无新增权限。 | 待发布 |
| 0.29.3 | 2026-12-17 | `chrome_handoff` 按 `timeoutSec` 等待用户（最长 600 秒），修复超过 15 秒被 `BROWSER_TIMEOUT` 打断；新旧扩展能力协商兼容。无新增权限。 | 待发布 |
| 0.29.2 | 2026-12-14 | 扩展弹窗、确认框、右键菜单、交接横幅按浏览器语言显示中英文；Harness 插件设置页与 `@` 标签页菜单跟随 Harness 界面语言实时切换中英文。无新增权限。 | 待发布 |
| 0.29.1 | 2026-12-14 | 弹窗支持深色模式和按需展开的帮助说明。等待元素时减少整页扫描。Harness 插件支持通过 Docker 宿主机的内网地址配对。无新增权限。 | 待发布 |
| 0.26.0 | 2026-12-09 | 新增 `chrome_paste`：从系统剪贴板读取文本、先全选再粘贴进目标字段，只回报字符数和输入方式，不回传内容；页面忽略粘贴时退回浏览器直接插入同一段文本；剪贴板为空或窗口隐藏时明确报错。新增 `clipboardRead` 权限（仅此动作使用）。 | 待发布 |
| 0.25.0 | 2026-12-07 | 关闭「前台模式」后，普通单击、原生下拉、滚动到元素直接在页面内执行，需要真实输入时才在该窗口内切换标签页；新增 `chrome_fill_many` 批量填写（按字段报告结果）、`chrome_click` 的 `expect` 等待与快照翻页；`wait_response` 只匹配本次等待开始后发出的请求。`chrome_performance` 只是排障用的耗时报告，不是面向用户的功能。默认仍是前台模式，权限清单不变。 | 待发布 |
| 0.24.1 | 2026-12-07 | 扩展代码无变化，升版只为重新提交商店：0.24.0 的发布停在 tag 守卫（`release-v0.24.0` 落后 main 的文档提交），没有走到上传。权限清单不变。 | 已提交审核（2026-12-07） |
| 0.23.0 | 2026-12-07 | 仅 Harness 侧 bridge 变更：端口固定为 `port.json` 记住的那个（首次 18791），被占用先重试再报错，不再自动顺延；扩展按端口保存的配对令牌因此长期有效。扩展代码与权限清单不变。 | 待发布 |
| 0.22.0 | 2026-12-03 | `chrome_fill` 对富文本编辑器与受控输入框改为真实输入并回读确认；`chrome_storage` 默认脱敏、按 `includeValues=true` 返回明文；`chrome_cdp` 拒绝清单补充直接改页面的方法。权限清单不变。 | Published（2026-12-03 审核通过） |
| 0.21.0 | 2026-12-03 | 新增 `chrome_cdp` 原始协议通道（带禁止清单）、`chrome_wait changed=true`、`chrome_network headers=true` 与耗时字段。权限清单不变。 | Published（2026-12-03 审核通过） |
| 0.20.1 | 2026-12-02 | 弹窗底部显示扩展版本号；Service Worker 未启动时明确提示「扩展后台脚本没有启动」并指向 `chrome://extensions`；README 增加安装后最小自检；新增 `npm run check:store` 校验 npm 与商店版本漂移。权限清单不变（#78）。 | Published |
| 0.20.0 | 2026-11-30 | 空闲标签页自动关闭改为默认开启（显式存 `false` 才关）；标签页右键菜单创建失败时回退到 `page` 上下文，避免旧版 Chrome 直接崩掉后台脚本；插件启动时加载 bridgeOptions。权限清单不变。 | Published（商店从 0.20.0 起替代 0.19.0） |
| 0.19.0 | 2026-11-29 | 快照分页（`region`/`maxElements`/`offset`）、失效 ref 自动重绑、`chrome_network` 过滤、`chrome_mock` 请求模拟、`chrome_storage` 只读存储查看、同站跨源 iframe 读取与点击、能力协商（`capabilities`/`missingCapabilities`）。权限清单不变。 | Superseded（在架 11-29 至 12-02，Chrome <148 会崩，#78） |
| 0.18.0 | 2026-11-28 | 进阶可选项：弹窗新增「服务器地址」，可连同一内网的另一台机器；只接受环回和内网 IP，默认仍是 `127.0.0.1`。CSP 的 `connect-src` 从固定回环放宽为任意 `ws:` 目标，因为 CSP 无法表达网段；实际可用地址由弹窗校验和 Harness 侧的 `DSH_CHROME_USE_BIND_HOST` 限制。 | Draft（未上传商店） |
| 0.17.0 | 2026-11-26 | 标签页右键菜单复制 DSH Chrome Use 引用；新增 `contextMenus`、`offscreen`、`clipboardWrite` 权限，只写剪贴板不读取。 | Draft（未上传商店） |
| 0.16.1 | 2026-11-26 | 调试器被其他扩展的 `chrome-extension://` frame 拦截时列出 frame 与扩展 ID，并给 `chrome://extensions/?id=` 定位；Chrome 主动 detach 但标签页还在时保留占用；detach 原因和关闭方（idle / chat / cleanup / disconnect）写进提示；`chrome_doctor` 在未附加时返回标签页状态和 frame 列表。新增 `webNavigation` 权限。 | Draft（未上传商店） |
| 0.16.0 | 2026-11-24 | 输入框 `@` 选择标签页；商店安装与自动重连保持稳定。 | Published |
| 0.15.1 | 2026-11-23 | 修复运行期 skill 加载；补构建产物校验。 | Published |
| 0.15.0 | 2026-11-19 | 自动关闭空闲标签页（默认关闭）；弹窗开关和超时设置。 | Published |

## Review Notes

### Known Issues / Limitations

- 需要 `debugger` 权限，Chrome 会在被操作的标签页顶部显示调试提示条；这是产品工作方式，不是异常。
- 不能操作 `chrome://`、Chrome 应用商店等受保护页面；这类页面会明确报错。
- 调试器附加会被页面中属于其他扩展的 `chrome-extension://` frame 阻止（Chromium 行为）。0.16.1 起会列出是哪个扩展、哪个 frame，并提示到 `chrome://extensions/?id=<id>` 禁用；这不是本扩展能绕过的限制。
- 多个 Harness 同时连接时，标签页占用由扩展统一协调；扩展重载或浏览器重启会清空占用，需要重新 claim。
- `webNavigation` 只在附加失败时按标签页读取 frame 列表，用于诊断，不用于追踪浏览历史。
- 0.18.0 放宽 `connect-src` 到 `ws:`：CSP 不能写网段，所以地址限制由弹窗校验（只允许环回和内网 IP）和 Harness 侧绑定地址共同保证；默认仍只连 `127.0.0.1`，连接仍是明文 WebSocket，用户可在弹窗里看到并清除该地址。
- 点击标签页右键菜单中的复制命令时，扩展用 `clipboardWrite` 写入一条引用。只有调用 `chrome_paste` 时才用 `clipboardRead` 读取文本，粘贴结果不含原文。

### Rejection History

暂无。

## 上架状态与发布流程

扩展已在 Chrome 应用商店公开，用户可以直接从上面的商店地址安装，并由 Chrome 自动更新。

仓库发布（npm / GitHub release）不会自动更新商店版本：仓库里的版本更新后，需要把 `npm run package` 生成的 `dist/dsh-chrome-use-<version>.zip` 重新上传到商店，审核通过后用户才会收到更新。扩展包、本文件和 `PRIVACY.md` 要一起更新。

目前没有准备 Edge 商店版本。
