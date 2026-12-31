# 更新日志

## [0.36.0] - 2026-12-31

- 默认只展示 `chrome_help` 和 `chrome_call`。先查询操作名和参数，再调用对应操作。查询不会向后续对话追加工具定义。
- 外层审批和日志显示 `chrome_call`。按原工具名分别审批时，请设置 `DSH_CHROME_USE_TOOL_MODE=static`。`tiered` 模式仍可用。
- 扩展只同步版本号，不新增权限。已安装的 0.35.0 扩展可以继续使用。

## [0.35.0] - 2026-12-31

- 页面没有焦点时，`chrome_fill` 优先在后台填写普通文本框。受限控件和后续需要按键的操作仍使用浏览器输入。`chrome_wait` 可等待元素稳定且未被遮挡，或列出弹窗和侧栏。
- 新增实验性工具 `chrome_feishu_workflow`，可检查已显示的流程节点和失败日志。仅支持调整已启用且没有草稿的每日定时。先预览，确认后保存一次，刷新后核验，不执行或重跑工作流。
- `chrome_feishu_bitable` 支持查看字段信息、按条件筛选底表，以及按记录 ID 预览和更新最多 100 条记录。需要单独配置飞书用户授权。
- 请同步更新宿主和扩展，本版不新增浏览器权限。

## [0.34.1] - 2026-12-30

- 适配 DSH 0.4.1-alpha.1 默认的智能体模式（PTC）。两份内置指南说明如何通过 `run_code` 调用工具。`chrome_load_tools` 在 SDK 中声明返回的工具名和提示，新工具在下一步可用。传统模式仍可直接调用工具。
- 从 0.33.0 升级还包含下方 0.34.0 的两项改动：按视口坐标点击，以及飞书多维表格读取、定位和预览后追加。两项都需要配套的新版扩展。多维表格还需单独配置飞书用户授权，写入前须确认预览。

## [0.34.0] - 2026-12-28

- `chrome_click`、`chrome_action_diff` 和 `chrome_test_report` 支持按视口 CSS 坐标点击画布，无需元素引用。
- 新增 `chrome_feishu_bitable`，可读取飞书多维表格、按记录和字段定位单元格、预览并批量追加最多 100 行，写入后逐行回读。需要在宿主单独配置飞书用户授权。

## [0.33.0] - 2026-12-27

### 新增

- 飞书中国站文档支持实验性图文编辑。可以用 Markdown 和指定的 PNG、JPEG 图片新建文档、追加内容、在段后插入或替换一个普通段落。先预览，确认后在 60 秒内应用一次。未能确认保存或回读结果时，请先检查文档，不要重复提交。
- 可以录制网页操作，核对步骤后回放。录制不保存输入值。断线后可查看执行回执，避免重复操作。
- 可以把分页表格和虚拟滚动表格导出为 JSON、CSV 或 XLSX，也可以对比操作前后的截图、控件和网络请求，生成本地测试报告。
- 新增独立的 `dsh-chrome-use-mcp` 命令，供支持 stdio 的 MCP 客户端使用。它只开放部分工具，飞书文档仅可读取，不能编辑或导出。

### 改进与修复

- 加快长文和 JSON 摘要读取，修复飞书长文在首屏就被判定为读完的问题。内容未加载完或图片超限时会标明缺失原因。
- 修复中文网络响应乱码、页面切换后的请求误判，以及截断处可能露出敏感输入的问题。读取网页存储时默认只显示键名。
- 包含未单独发布的 0.32.1 修复：截图按当前模型判断能否附图，添加附件失败时保留本地路径；插件停用时注销标签页引用的输入源。

请同步更新 Harness 插件和 Chrome 扩展以使用新功能。无新增 Chrome 权限。飞书编辑已在模拟页面验证，尚未在真实飞书文档上试写。

## [0.32.1] - 2026-12-27

- 截图和长截图按当前模型判断能否附图，不再混用父会话和子代理的模型配置。模型明确不支持图片或添加附件失败时，返回本地路径和 `inline: false`，不自动重截或重传。
- 插件作用域结束时，注销标签页引用的输入源。Chrome 扩展只同步版本号，权限不变。

## [0.32.0] - 2026-12-25

### 新增

- 飞书云文档只读能力：新增 `chrome_feishu_read` 和 `chrome_feishu_export`。对已占用标签页中的飞书 docx 或渲染为 docx 的 wiki，可检查页面、分块读取并定位标题/原文/类型，导出单篇 Markdown 到本地独立目录。只处理当前页面引用的受限图片，缺图、未知块、隐藏块或预算不足都显式返回 `partial`；不依赖 `lark-cli`，不支持编辑、评论或移动。新增 `feishu-docs` 运行期 skill，并补充真实飞书页面结构支持。
- 官方插件管理页打开 `dsh-chrome-use` 时，“设置”标签直接显示与左下角设置相同的连接状态、配对和更新检查界面，复用同一份状态，不再只有空白页。
- 包含 0.31.1 对嵌套开放 Shadow DOM 中元素查找的修复。无新增 Chrome 权限。

## [0.31.1] - 2026-12-25

- 修复选择器只能查找一层开放 Shadow DOM 的问题。读取页面、抓取数据和清理拖拽标记时，现在也能找到嵌套组件内的元素。仍优先匹配浅层元素，无新增权限。
- 官方插件管理页打开 `dsh-chrome-use` 时，“设置”标签直接显示与左下角设置相同的连接状态、配对和更新检查界面，不再只有空白页。复用同一份状态，无新增配置或权限。

## [0.31.0] - 2026-12-24

### 修复

- 重连失败后不再残留标签页占用：扩展确认租约真正释放后才报告释放；Host 收到明确释放结果或 `TAB_NOT_LEASED` 时才交还占用，并按等待顺序交给下一个 Harness。输入前区分窗口失焦与控件失效，页面文档没有焦点时返回 `INPUT_DOCUMENT_NOT_FOCUSED`，提示用户聚焦页面，不自动重放输入。无新增权限。
- 设置页检查更新时，如果收到网页、空响应或格式错误的版本信息，会提示“无法识别版本号”，不再显示响应片段。仅修改 Host。

### 兼容性

- 明确支持 DeepSeek Harness 0.4.0-alpha.1：`package.json` 顶层新增 `engines.dsh`（`>=0.2.1-rc.2`），与现有 `dsh.engines.dsh` 声明一致。仅修改 Host 与元数据。

## [0.30.1] - 2026-12-21

- 修复 `chrome_handoff` 在说明较长或包含较多引号、反斜线时不显示横幅的问题。现在横幅会显示完整说明，用户可以点击按钮确认完成。无新增权限。

## [0.30.0] - 2026-12-19

- 长快照共享引用前缀，支持显式基线和增量读取。脚本如需原始 JSON，请设置 `DSH_CHROME_USE_AX_RENDER=json`。
- 支持按条件执行步骤、按角色和名称定位、并行核验和限制执行预算。已知同页点击可跳过新标签等待。
- 长正文和表格可以分块续读，截图支持局部预览。工具按需加载需显式开启。
- 改进断线恢复、跨标签页调度、输入核验和粘贴后的短期回显遮盖。写入结果未知时不自动重放。旧扩展不支持安全输入时会拒绝相关操作，请同步更新扩展。无新增 Chrome 权限。

## [0.29.6] - 2026-12-19

### 修复

- `chrome_drag` 现在也能操作开放 Shadow DOM 里的元素：拖拽源和目标标记的查找、HTML5 拖放的元素定位与拖后清理都改用能穿透 shadow root 的查询，`toText` 也会在开放的 shadow root 里按文字找放置区。此前 Web Components 页面里的拖拽会报 `DRAG_SOURCE_GONE` 或 `DRAG_TARGET_NOT_FOUND`。无新增权限，普通 DOM 的拖拽行为不变。

## [0.29.5] - 2026-12-18

### 修复

- `chrome_key` 的粘贴、复制、剪切快捷键现在会附带浏览器编辑命令：`meta/ctrl + v` 发送 `paste`，`+ c` 发送 `copy`，`+ x` 发送 `cut`，返回值里也会带 `command`。此前注入的按键只有 keydown/keyup，网页里的 canvas 编辑器（如 WPS WebOffice 表格）收不到粘贴事件，表现为静默失败。另外新增可选的 `command` 参数，可为任意组合显式指定 `paste`、`copy` 或 `cut`。无新增权限。

## [0.29.4] - 2026-12-18

### 修复

- `chrome_hover`、`chrome_scroll_to`、`chrome_screenshot` 的 `selector` 现在也会穿透开放的 Shadow DOM 查找元素，和 `chrome_wait`、`chrome_content`、`chrome_scrape` 保持一致。此前 Web Components 页面里藏在 shadow root 的元素会报 `SELECTOR_NOT_FOUND`。无新增权限，原有普通 DOM 选择器行为不变。

## [0.29.3] - 2026-12-17

### 修复

- `chrome_handoff` 现在真的会按自己声明的 `timeoutSec` 等用户（默认 300 秒，最长 600 秒）。此前桥接层对所有命令统一 15 秒超时，扩展端又只接受 20 秒内的截止时间，用户超过 15 秒没点「我做完了」横幅就会被撤掉并报 `BROWSER_TIMEOUT`。新版扩展在握手时声明 `handoff-wait`；桥接层只对声明了该能力的扩展放宽 `handoff` 的截止时间，旧扩展保持原行为。无新增权限。

## [0.29.2] - 2026-12-14

### 新增

- 扩展弹窗、受保护站点确认框、右键菜单和交接横幅按浏览器界面语言自动显示中文或英文；Harness 插件设置页与 `@` 标签页菜单跟随 Harness 界面语言实时切换中英文，其他语言回退英文。无新增权限，工具参数与返回结构不变。

## [0.29.1] - 2026-12-14

### 修复

- `chrome_wait` 和 `chrome_assert` 在判定选择器超时前会检查开放的 Shadow DOM，避免漏掉最后 250 毫秒内出现的元素。等待期间仍限制扫描频率。
- 修复 Docker 发布地址与容器监听地址不同时无法配对的问题（#95）。升级 Harness 插件后，将 `DSH_CHROME_USE_PUBLIC_HOST` 设为宿主机内网 IP，扩展中填写同一 IP。宿主机与容器端口必须一致。无需等待 Chrome 扩展更新。
- 不设置新变量时，原有连接方式不变。配置示例见 [Docker 连接说明](https://github.com/tao1020/dsh-chrome-use/blob/release-v0.29.1/README.md#7-跨机器连接进阶可选项只允许内网)。

### 从 0.28.0 升级

- 本版包含 0.29.0 的扩展改动：等待元素出现时减少整页扫描，弹窗支持深色模式，设置项旁的问号可展开说明。没有新增权限。

## [0.29.0] - 2026-12-13

### 优化

- `chrome_wait` / `chrome_assert` 的 selector 条件不再每轮都遍历整页找 shadow root：第一个轮次、每 4 轮、以及超时前最后 1 秒各做一次深扫，其余轮次只做 `document.querySelector`。普通 DOM 里的元素仍然每轮判定（最坏 250ms 发现），藏在 shadow root 里的元素最坏 1 秒发现。页面在高频变动、等待的又是不存在的 selector 时，之前每秒最多约 31 次全树遍历会落到页面主线程上，现在压到最多 5 次。
- `gone: true`（等元素消失）不受节流影响：一次“查不到”就是“已经消失”，所以这种等待始终深扫，避免把 shadow root 里还活着的元素误判为消失。
- 扩展弹窗界面重排：每个配置压成一行（标题 + 开关），原来占据大段篇幅的解释收进标题旁的圆圈问号——鼠标移上去或点一下才展开，点别处或按 Esc 收起。整体换成与 Harness 设置页一致的卡片、描边和文字层级，并跟随系统深色模式。

### 说明

- 工具参数、返回结构和错误码都没有变化；不传 selector 的等待不受影响。

## [0.28.0] - 2026-12-10

### 新增

- 动作后的页面变化：`chrome_click`、`chrome_fill`、`chrome_fill_many`、`chrome_select`、`chrome_key`、`chrome_paste` 等改页面动作支持 `observe: "diff"`。第一次调用记录基线，之后每次只回报新增、消失和被改动的元素（`added` / `removed` / `updated` 和 `+ - ~` 行），不用再整页重读一遍快照。
- `chrome_batch`：一次调用串行执行最多 12 个动作（click、fill、select、key、hover、scroll、wait、assert 等）。页面在两步之间跳转时默认停下并回报 `stopped: "navigated"`，避免拿旧 ref 在导航后的新页面上乱点。
- 敏感值脱敏：写进密码框的值会在 15 秒内从快照、正文、网络响应里被替换成 `••••`，模型读过页面也拿不到刚填的密码或 token。
- `chrome_handoff`：把标签页暂时交还给用户（比如扫二维码、输短信验证码）。页面上显示一条“我做完了”的横幅，在此期间其他操作会被拒绝（`HANDOFF_ACTIVE`），用户点完之后返回 `done: true`。
- `chrome_protect`：把某个站点登记为受保护站点（`action=add|remove|list`）。受保护站点上的改页面动作会先弹一个确认窗口，用户点“允许 15 分钟”后同类操作才放行，否则返回 `PROTECTED_SITE_CONFIRM`。
- 紧急暂停：`Alt+Shift+X` 立即停掉所有改页面动作，直到调用 `chrome_protect` 的 `action=resume`；扩展在被怀疑跑偏时有这个总闸。

### 说明

- 插入反射（diff、脱敏、暂停）都不改变既有工具的参数和返回结构；不开 `observe` 时行为与 0.27.0 相同。


## [0.27.0] - 2026-12-10

### 新增

- `chrome_screenshot` 支持 `format`、`quality` 和 `maxWidth`：`format=jpeg` 配 `quality` 显著减小体积，`maxWidth` 按 CSS 像素等比缩小整张图（整页、元素、视口都支持）。桥接层按真实格式校验文件头并按 `.jpg` / `.png` 落盘，`inline=true` 也按对应 MIME 返回，方便先缩图再送模型以省 token。
- `chrome_click` 的回执增加 `openedTabId`：点击打开新标签页（`target=_blank`、`window.open`）时直接告诉调用方新标签的 id，不用再靠 `chrome_tabs` 猜。

## [0.26.0] - 2026-12-09

### 新增

- `chrome_paste`：把系统剪贴板里的文本粘进指定输入框、textarea 或 contenteditable 元素。扩展读取剪贴板后先全选目标字段再发真实粘贴（macOS 用 `meta+V`，其他平台 `ctrl+V`），页面吞掉粘贴时退回 `Input.insertText` 插入同一段文本；结果只回报字符数、输入方式和是否完成，**不返回粘贴的内容**，密码、令牌这类值因此不会进入对话记录。同站子框架走 `execCommand('insertText')`，跨域框架仍按 `FRAME_UNSUPPORTED` 处理。
- 新增 `clipboardRead` 权限，只在 `chrome_paste` 这次调用里读取系统剪贴板；失败码 `CLIPBOARD_EMPTY`、`CLIPBOARD_READ_FAILED`、`CLIPBOARD_PASTE_REJECTED` 都带下一步建议。

### 说明

- `chrome_paste` 需要能显示目标标签页：窗口最小化或被完全遮挡时返回 `PAGE_HIDDEN`，不会挂起等待输入。

## [0.25.1] - 2026-12-09

### 修复

- 从仓库移除误提交的 `node_modules` 符号链接（它指向本机绝对路径），它会破坏 `npm ci` 之后的 `git diff --exit-code` 检查，导致 npm 发布任务失败；`scripts/check.mjs` 增加守卫，再提交同名条目就直接报错。扩展代码与 0.25.0 完全相同，商店版本仍为 0.25.0。

## [0.25.0] - 2026-12-07

### 新增

- `chrome_fill_many`：一次调用填写最多 20 个独立原生文本框，页面内逐字段写值并回报每个字段的状态；遇到下拉、复选框、富文本编辑器等需要键盘的控件时自动退回逐字段输入。
- `chrome_performance`：汇总当前会话最近 200 次浏览器调用的耗时（浏览器内、输入排队、页面等待、标签页切换次数），用来判断慢在哪一步。它只服务排障，不是面向用户的功能。
- `chrome_click` 支持 `expect.response` / `expect.change`：点击后在同一次调用里等目标网络响应或页面文字变化；等待在点击前就已就位，不会漏掉快速响应。
- 快照支持 `region`、`includeFrames=false`，大页面只读需要的部分。

### 变更

- 普通单击、原生下拉、滚动到元素在后台模式下直接在页面内执行，不必先把 Chrome 抬到最前。后台模式仍需真实输入时，只在该窗口内切换标签页；窗口被最小化或完全遮挡时返回 `PAGE_HIDDEN`。
- `chrome_fill_many` 按字段返回 `filled` / `unverified` / `unavailable`：只读或禁用的字段单独标记，其余字段照常写入，不再因为一个字段整批放弃。
- 合并批量读取标签页信息、合并元素定位与点击的往返，页面条件在 DOM 变化后被更早检查。

### 修复

- `wait_response` 只接受本次等待开始之后发出的请求，不再被页面自己的轮询或预取响应误命中。
- 命令取消或超时后，扩展不再单方面释放标签占用；否则 Harness 侧仍认为持有该标签，下一次调用会得到 `TAB_NOT_LEASED`。
- 正文和元素文本截断不再切断 emoji 等代理对。

### 说明

- 后台执行是可选的，默认仍开启前台模式。在设置弹窗关闭「前台模式」后才会走上面这些后台路径。点击、填写等需要真实输入的操作在前台模式下照旧把 Chrome 抬到最前；原生下拉和滚动到元素只改页面状态，两种模式下都不会为了它们抬窗口。
## [0.24.1] - 2026-12-07

### 变更

- 扩展代码没有变化，这次升版只为把 0.24.0 的改动重新提交商店：0.24.0 的发布尝试停在 tag 守卫（`release-v0.24.0` 落后 main 的文档提交），没有走到上传。

### 发布

- 新增 `docs/` 静态站点，由 GitHub Pages 从 main 的 `docs/` 发布：`index.html` 是首页，`privacy.html` 与 `PRIVACY.md` 内容一致。Google OAuth 应用发布到正式版后，品牌页的首页、隐私权政策链接和授权网域 `tao1020.github.io` 都指向这里。
- `docs/google857ed35dbb4492bc.html` 是 Search Console 的所有权验证文件，删掉会让网域验证失效，进而让品牌页保存失败。

## [0.24.0] - 2026-12-07

### 变更

- 设置页重做视觉层次：页头是标题、版本胶囊和一行说明，Star 入口改成带细边框的小胶囊；四块内容（连接状态、安装、配对、版本更新）各由一个 13px 小标题和一张 0.5px 描边圆角卡片组成。卡片、按钮、状态点全部改用宿主 `--dsw-*` 设计 token，浅色、深色、窄宽度和键盘焦点环都有对应样式，不再有内联样式。
- 「安装」「配对」在未连接时带 ①② 序号，连上后序号消失——那时它们不再是先后的步骤。
- 配对码单独一块浅底区域：26px 等宽大字、右上「复制」、底部进度条和 `剩余 mm:ss`、右侧「换一个」；过期时加删除线并换成「重新生成」。
- 连接状态点分三态：已连接为绿、有活码正在等扩展连接时为琥珀（页面每 2.5 秒轮询一次）、读取失败为红。

### 发布

- 设置页第一次显示插件版本，页头胶囊和「版本更新」卡片取自同一个 `package.json` 版本号。

## [0.23.0] - 2026-12-07

### 变更

- 端口不再自动顺延：不设置 `DSH_CHROME_USE_PORT` 时绑定 `port.json` 记住的端口（首次 18791），被占用先重试 5 秒、仍然占用就报 `BRIDGE_START_FAILED`，不再换到 18793..18801。扩展按端口保存配对令牌，静默换端口会让用户已经连好的 Harness 变成「忘记」状态；端口现在是一个 Harness 整个生命周期里的固定身份。
- `chrome_status` 和设置页去掉 `requestedPort`：不再有「请求端口」和「实际端口」不一致的情况，设置页也不再显示「已自动改用」。

## [0.22.0] - 2026-12-03

### 新增

- `chrome_storage` 默认脱敏：Cookie、localStorage、sessionStorage 的值一律返回 `[redacted]`，只保留键名和 Cookie 的 domain/path/httpOnly/secure/有效期等元数据，足够判断「这个站点登录了没有」；确实需要值时传 `includeValues=true`，响应里的 `valuesRedacted` 表明当前是哪种模式。和网络请求头一样，值只在明确要求时才离开页面。
- 新增动作链测试 `npm run integration`：在真实 Chrome 里加载扩展并跑 claim → fill → click → wait → assert，覆盖普通输入框、模拟 React 的受控输入框、模拟 ProseMirror/Lexical 的 contenteditable、日期输入框、会回滚输入的自锁字段，以及同源 iframe 里的填写；之前在 CI 上只验证「扩展装上了、后台起来了」。

### 变更

- `chrome_fill` 在子框架里改为真实输入：不再直接赋 `textContent`/`value` 再派 `input`/`change`，而是选中内容后由浏览器打字。contenteditable、React 受控输入框和 ProseMirror/Lexical 这类会从自己的模型重绘、丢弃程序化赋值的编辑器现在能填进去；主框架路径本来就走真实输入。
- `chrome_fill` 填完回读一次，确认文字真的留住了：判定标准是「值相对填写前发生了变化」，字段原本就有内容、这次键入却被丢掉时也会报错；编辑器把它吞掉时先试 `execCommand('insertText')` 的粘贴路径，仍然丢就报 `INPUT_SYNTHETIC_REJECTED` 并提示先点进编辑区，而不是静默成功让下一步去猜。
- 日期、时间、月、周、范围和颜色输入框改为走原生 value setter（它们不接受打字），写完立刻断言值符合格式，不符合报 `INPUT_VALUE_REJECTED`；主框架和子框架一致。
- 子框架填写的探针和回读改用快照时记录的执行上下文：框架在填写中途导航会得到 `STALE_ELEMENT`，而不是被误判成「编辑器拒绝了输入」。
- `chrome_cdp` 的拒绝清单补充会直接改页面的方法：`DOM.setAttributeValue`/`setOuterHTML`/`removeNode`/`setFileInputFiles` 等、`CSS.setStyleTexts` 等、`Page.setDocumentContent`、`Network.setExtraHTTPHeaders`。它们绕过页面自身状态，之后拿到的 ref 和内容会和页面对不上。

### 修复

- `npm run check:store` 把跨小版本的发布算成 99 个版本落后：旧算法按「小版本 ×100」编码，于 0.20.1 在商店、0.21.0 在审时误报失败。现在从 registry 的版本列表里数真实发布数，`lagFrom` 也改成「主版本 ×1000、小版本 1、同小版本内每个补丁 1」。0.20.1 → 0.21.0 现在是「落后 1 个版本，在允许范围内」。

### 发布

- `npm run integration` 进 CI：每次 push/PR 都在真实 Chrome 里跑一遍动作链，不再只靠手工验收记录（`docs/test-results.md` 此前停在 0.1.1）。

## [0.21.0] - 2026-12-02

### 新增

- 新增 `chrome_cdp`：直接发送一条 Chrome DevTools Protocol 方法，用于工具没有封装的调试场景（`DOM.getBoxModel`、`Network.getResponseBody` 等），最多返回 100000 字符。会破坏会话或你已保存数据的方法一律拒绝并返回 `CDP_METHOD_BLOCKED`：`Target.*`、`Browser.*`、`Debugger.*`、`HeapProfiler.*`、任何 `*.disable`、`Fetch.*`（`chrome_mock` 独占）、`Emulation` 与 `Network` 的视口/UA/网络覆盖（改用 `chrome_emulate`）、`Page.crash`、`Page.add/removeScriptToEvaluateOnNewDocument`、`Storage.*`、`Network` 的写 Cookie 方法。它不是只读通道：能读请求体，也能改页面状态。只有会注入输入或处理对话框的方法（`Input.*`、`Page.handleJavaScriptDialog` 等）才和点击共用全局输入锁，只读调用不再排在点击后面等一整个超时。
- `chrome_wait` 新增 `changed=true`：以调用那一刻的文字为基线，等内容变化就返回 `before` 和 `after`。适合「提交表单后等结果」「列表重新渲染后等新内容」，不用再猜具体会变成什么文字。必须配 `selector` 或 `ref`，且不能和 `gone` 同时用。比较覆盖整个元素而不只是开头一段（整段文字的 32 位摘要，超过 100000 字符才退回首尾各 50000），所以日志面板在底部追加内容、或同长度的中段改动都算变化；返回的 `before`/`after` 各只取前 500 字符，变化落在更后面时会额外给 `changeNote` 说明。用 `ref` 时若页面把节点换掉（列表重新渲染），会跟到新节点并说明 `after` 来自新元素，而不是拿着已脱离文档的旧节点一直等到超时；新节点也找不到时报 `WAIT_CHANGED_SOURCE_MISSING` 并建议改用 `selector`。
- `chrome_network` 新增请求头与响应头：按 `requestId` 加 `headers=true` 读取，名字里带 `token`、`secret`、`passw`、`api-key`、`credential`、`session`、`cookie`、`jwt`、`bearer`、`signature`、`authorization` 的头部，值在记录阶段就替换成 `[redacted]`（按名字子串匹配，站点自造的 `X-Access-Token`、`X-CSRFToken` 这类也覆盖），`referer` 只保留来源和路径；头部超过 40 个时返回 `headersTruncated: true` 而不是静默丢弃。列表新增 `ttfbMs`（到响应头）与 `durationMs`（到响应体结束）两个耗时字段，它们是扩展收到事件时测的，不是 Chrome 内部时间。

### 变更

- 网络记录里同一 `requestId` 的重定向保留第一次请求的开始时间，耗时统计覆盖整条跳转链，同时采用最后一跳的方法和请求头。
- 点击时插入的 `➤` 标记改为每个文档只保留一个元素，连续点击移动同一个标记，不再往页面里叠加节点。

### 修复

- `chrome_click` 的标记元素反复创建会在高频点击时堆积，现改为复用（同上）。

### 发布

- CI 新增 `Old Chrome smoke`：用 Chrome for Testing 120.0.6099.109 真实加载扩展，拦住「用了新版 Chrome 才有的 API，导致声明支持的最低版本用户启动即崩」这类回归（#78 的 0.19.0 事故）。只在 `workflow_dispatch` 和 `release-v*` tag 上跑，日常 push/PR 仍跑现有的新版冒烟，不额外下载约 150MB。固定在 `ubuntu-22.04` 是因为 22.04 的库名与 Chrome 120 的构建环境一致，且还没有后续版本对下载版 Chrome 的 user-namespace 限制。
- `scripts/smoke-extension.mjs` 支持两条安装路径：先跑 `CHROME_BIN --version`，136 及更老用 `--load-extension`，137 及更新走 DevTools `Extensions` 域（137 起品牌版移除了 `--load-extension`）。旧路径拿不到 Chrome 的安装回执，因此失败时读 `chrome://extensions-internals`，把「没装上」「装上了但后台没起来」「后台起来了但版本不对」分开报，不再一律显示成「service worker 没启动」。Chrome 提前退出时会立刻失败并带上 stderr 尾部，不再干等 20 秒超时。

## [0.20.1] - 2026-12-02

### 新增

- 弹窗底部显示扩展自身版本号 `vX.Y.Z`，和 `chrome://extensions` 里的版本对照一眼就能发现版本错配（#78）。
- 新增 `npm run check:store`：读取 npm `latest` 与 Chrome 更新服务器当前下发的商店版本，同一主版本内落后超过 1 个版本就以非零退出（跨主版本按 10000 个版本计，不会被当成「商店超前」放过），避免「npm 发了、商店没跟上」这种漂移再次静默发生（#78）。取不到任何一个版本都以非零退出并注明是 npm 还是商店那一步失败；`--local` 只打印本地版本，不联网。

### 修复

- Service Worker 没起来时弹窗只说「扩展没有响应」，用户无法定位。现在无论 `sendMessage` 是返回空还是直接 reject（Chrome 多数版本是后者），都会先探测后台再报错，直接提示「扩展后台脚本没有启动（vX.Y.Z）」，并指向 `chrome://extensions` 的红色错误按钮；后台还活着只是 `status` 出错时，仍显示原始错误，不会误报成没启动（#78）。

### 文档

- README 第 2 步（中英）增加最小自检：打开 `chrome://extensions` 确认卡片没有红色错误按钮，并核对版本号与弹窗一致（#78）。

## [0.20.0] - 2026-11-30

### 变更

- 空闲标签页自动关闭改为默认开启：以前 `autoCloseIdleTabs` 未设置时按关闭处理，绝大多数人从没勾选过，于是 Agent 用 `chrome_open` 打开的标签页在任务结束后一直累积。现在未设置时视为开启，只有显式存了 `false` 才关闭（读不到设置时仍然按关闭处理，避免在无法判断时执行破坏性清扫）。
- 清扫时新增 pinned 判断：用户把标签页固定（pinned）视为明确要保留，扩展会忘掉这条记录而不是每分钟重试，也绝不关闭。
- 弹窗「空闲标签页」一栏新增诊断行：显示正在跟踪的标签页数量与最早到期时间；`chrome_status` 消息回复新增 `idle` 字段（`enabled`、`tracked`、`timeoutSeconds`、`nextDueAt`）。
- `extension/idle-tabs.js` 导出 `normalizeActivity()` 并新增 `summary()`，便于单测覆盖记录归一化和诊断数据。

### 修复

- 标签页已经被手动关掉时，清扫会静默忘掉记录，不再把它当成错误写进 `lastError`。

## [0.19.1] - 2026-11-30

### 修复

- 插件加载失败：`src/index.js` 用 `export { bridgeOptions } from './bridge-options.js'` 转出口，但 `apply()` 里直接调用 `bridgeOptions(...)`，本地作用域没有这个名字，0.19.0 一加载就抛 `ReferenceError: bridgeOptions is not defined`，所有 `chrome_*` 工具随之消失（#74）。改为显式 `import` 后再 `export`，并新增 `test/index.test.js` 直接调用 `apply()` 覆盖这条路径——以前所有测试都绕过 `apply()`，所以没抓到。
- 老版本浏览器 Service Worker 启动失败：`chrome.contextMenus.create()` 用了 `contexts: ['tab']`，这个枚举值 Chrome 148 才支持，143 及更早版本（含同内核的 Edge）会同步抛 `TypeError`，导致后台脚本一启动就崩、弹窗「连接」无反应（#75）。现在先按 `tab` 创建，抛错时回退到 `page`，右键菜单在页面右键里仍可复制标签页引用；`test/tab-reference.test.js` 用会抛错的假 `chrome.contextMenus` 覆盖回退分支。

## [0.19.0] - 2026-11-29

### 新增

- `chrome_snapshot` 支持 `region`（只读某个子树）、`maxElements`/`offset`（分页）并在还有内容时返回 `nextOffset`，长页面不再只能截取前 500 个元素。
- 元素失效自动重绑：ref 指向的节点被重新渲染后，扩展会按“角色 + 可访问名称”唯一匹配重试一次；快照回复里的 `healed` 报告重绑次数，仍然唯一不了才报 `STALE_ELEMENT`。
- `chrome_network` 支持 `urlContains`、`status`、`method` 过滤，长会话里不用再翻整个列表。
- 新增 `chrome_mock`：按 URL（可加 method）模拟响应或让请求失败，用于复现空态、错误态和慢接口，规则存在期间才开启拦截。
- 新增 `chrome_storage`：只读查看当前页面的 Cookie、localStorage、sessionStorage，便于确认登录态；不提供任何写入。
- 同站跨源 iframe：快照会把同站 iframe 内的元素一并列出（带 `frame=true` 和 `frameUrl`），点击、填写、选择在子框架内可用。`chrome.debugger` 拒绝 `Target` 域、`DOM.getDocument({pierce:true})` 也看不进跨域框架，所以实现走 `Page.createIsolatedWorld` + `Runtime.evaluate`，在框架自己的隔离世界里执行页面 JavaScript。跨站或沙箱 iframe（YouTube 嵌入、第三方支付/验证码）是独立进程，`Page.getFrameTree` 根本不列，扩展读不到也不会提示，需要用户自己操作。frame ref 只支持这三类动作，悬停、拖拽、上传、右键点击会明确报 `FRAME_UNSUPPORTED`，不会退化成操作主文档里的同名元素。
- 能力协商：扩展在握手和 `chrome_status` 里报告 `capabilities` / `version`，桥接层的 `status()` 返回 `missingCapabilities`，旧扩展会明确说明缺哪项能力。
- 真实 Chrome 冒烟：`npm run smoke` 用无头 Chrome 通过 `Extensions.loadUnpacked` 加载未打包扩展（Chrome 137+ 的品牌版已忽略 `--load-extension`），校验由路径推出的扩展 id、等 service worker 起来，并在 worker 里读 `chrome.runtime.getManifest().version` 与 `package.json` 比对；CI 新增 `Real Chrome smoke` 任务。
- 商店发布流水线：`npm run publish:store`（`scripts/publish-store.mjs`）通过 Chrome Web Store API 上传 `dist/` 里的 zip 并提交审核，`.github/workflows/publish-store.yml` 提供带环境审批的工作流；凭据只从环境读取。

### 修复（独立评审后）

- 分页把主文档和子框架元素放进同一个列表再切 `offset`/`limit`，`maxElements` 不会被框架元素撑破，翻页时框架元素不再每页重复，也不会出现「后面永远读不到」或 `nextOffset` 无限循环；`truncated` 只在真的还有内容时为真。
- `healed` 改为每份快照的计数，不再累计历史。
- `chrome_storage` 的 `kind` 默认值生效（默认 `cookies`），Cookie 只允许读当前标签页同源地址，避免顺手读到别的站点。
- `chrome_mock` 的规则现在递归校验（缺字段、未知字段、`status: 9999`、空 `urlContains` 都会被拒）；模拟响应失败时改为放行请求，页面不会因为一条坏规则卡死。
- 先开启拦截再写入规则，`Fetch.enable` 失败时不会留下半套 mock 状态。

### 文档

- README 增加维护者一节（冒烟、商店发布、tag 与版本一致性要求），技能正文补充分页、重绑、`chrome_mock`、`chrome_storage`、跨域框架和能力自报的用法。
## [0.18.0] - 2026-11-28

### 新增

- 「进阶：服务器地址」：Chrome 和 Harness 不在同一台机器上时（例如 Chrome 跑在局域网另一台机器的远程桌面或容器里），可以在扩展弹窗里填 Harness 所在机器的内网 IP，不用再手改源码。默认仍是本机 `127.0.0.1`，地址留空就等于默认。
- Harness 侧新增 `DSH_CHROME_USE_BIND_HOST`，默认只监听 `127.0.0.1`；设成内网 IP 才会在该地址上监听，并要求同时显式设置 `DSH_CHROME_USE_PORT`，因为自动选端口只在回环上探测。
- 扩展弹窗的替代入口：一个 Chrome 配置同时只连一个服务器地址，多台机器用多个配置或 SSH 隧道。

### 安全

- 服务器地址只接受环回和内网地址：`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`fc00::/7`、`fe80::/10`；域名和公网 IP 直接拒绝，因为域名可以解析到任何地方，而这个设置决定页面内容发往哪里。
- 拒绝带前导零的 IPv4 写法。浏览器的 URL 解析器把 `010.0.0.1` 按八进制读成 `8.0.0.1`，只按十进制校验会让「只允许内网」的承诺失效；现在 `010.0.0.1`、`192.168.1.020`、`10.0.0.08` 都会被明确拒绝并提示改成十进制写法。
- 每个已保存的端口记着自己配对的那台机器，令牌只会发回给发出它的地址：换了服务器地址必须重新配对，重连和弹窗里「连接」都拨回原地址，不会把 A 机器的令牌发到 B 机器。
- 改地址是事务式的：先握手，成功后保存新地址；失败、地址写错或目标机没开，旧令牌、旧连接和留言游标都保持原样，不会因为一次笔误丢掉配对。
- IPv6 地址按 URL 解析器的规范形式校验和比较，`fd00::zz`、`fe80:`、带网卡后缀的写法会被拒绝，`fe80:0:0:0:0:0:0:1` 与 `fe80::1` 视为同一台机器。
- 桥的 `Host` 校验跟着绑定地址走：监听回环时同时接受 `127.0.0.1`、`localhost`、`[::1]` 三种写法，监听内网地址时只接受该地址。
- 扩展 CSP 的 `connect-src` 从 `ws://127.0.0.1:*` 放宽为 `ws:`，因为 CSP 无法表达网段；地址范围由弹窗校验和 Harness 侧绑定地址共同限制，默认行为不变。

### 其它

- 弹窗里没有名字的远端连接也会显示 `host:port`，不再和本机连接长得一样。
- 独立 JSON 运行器（`scripts/dev.mjs`）改用和插件相同的一套环境变量解析，`DSH_CHROME_USE_BIND_HOST` 在那里同样生效；`bridge.status()` 增加 `bindHost` 字段，远端场景下可以自查监听地址。

### 文档

- README 中英文各加一节「跨机器连接（进阶可选项，只允许内网）」，包含 `DSH_CHROME_USE_BIND_HOST` 用法、限制和 SSH 隧道建议。
- PRIVACY.md 说明可选的服务器地址以及页面内容会发往该地址。

## [0.17.2] - 2026-11-27

### 修复

- 能力清单从 6 条扩充到 16 条，覆盖配对与连接、标签页操作、正文与结构化抽取、表单与上传、等待与断言、响应式与弱网、截图与 PDF、下载确认、控制台与网络调试、清理关闭、空闲标签页、多 Harness 留言、保持唤醒和失败自愈。原来的 6 条会让人误以为插件只有这些能力。
- 清单的说明文字从「本插件承诺的全部能力」改为「能力总览」，不再夸大范围。
- 文档检查原先在整篇 skill 正文里找关键词，渲染出来的清单行会自己满足自己，比如「空闲标签页自动关闭」这一条的关键词就藏在标题里，删掉正文解释测试仍然通过。现在只检查清单之后的正文，并且要求关键词不能是标题的一部分。

## [0.17.1] - 2026-11-26

### 变更

- 插件自带的 skill 新增「能力清单」小节，把本插件对 agent 承诺的能力逐条列出：标签页读取与操作、`@` 选中的标签页引用、右键复制标签页引用、多 Harness 留言、空闲标签页自动关闭、失败后的结构化自愈指引。agent 装插件后能直接看到这些能力，不用去读 `CHANGELOG.md`。
- 「操作流程」第 2 条补充右键复制的用法：用户在标签页上右键「复制 DSH Chrome Use 引用」后粘贴，效果等同于用 `@` 选中标签页。
- `npm test` 新增检查：能力清单里每一项都必须在 skill 正文里被解释，否则测试失败并指出缺了哪个关键词。以后只发功能、不写 skill 文档会被 CI 拦住。

## [0.17.0] - 2026-11-26

### 新增

- Chrome 标签页右键菜单新增「复制 DSH Chrome Use 引用」：点一下就把该标签页的引用写进系统剪贴板，粘到 DSH 输入框里即可引用这个 tab，模型收到的内容和用 `@` 选标签页相同。引用同样是一行 `[Chrome 标签页 #123] 《标题》 网址` 加一条 `---` 分隔线；复制本身不需要先配对，也不占用标签页。
- 扩展新增 `contextMenus`、`offscreen` 和 `clipboardWrite` 权限：`contextMenus` 只注册这一项菜单；`offscreen` 和 `clipboardWrite` 只在点击复制时把这一条引用写进剪贴板。扩展没有申请 `clipboardRead`，不能读取剪贴板内容。

### 文档

- README（中/英）增加右键复制引用的说明。
- `PRIVACY.md` 和 `CHROMEWEBSTORE.md` 同步新增权限和剪贴板数据说明。

## [0.16.2] - 2026-11-26

### 变更

- `npm run check` 现在会扫描已提交的文本文件，发现合并冲突标记（`<<<<<<<`、`=======`、`>>>>>>>`）就让检查失败，并按 `文件:行号` 报出每一处，提示解决冲突后再提交。`node_modules`、`dist`、`lib` 等构建目录和二进制文件会跳过，避免误报。

## [0.16.1] - 2026-11-26

### 修复

- `chrome_claim` 被另一个扩展的 `chrome-extension://` 内嵌 frame 拦住时，错误信息会列出这些 frame 的 URL、frameId、parentFrameId 和扩展 ID，并给出 `chrome://extensions/?id=...` 方便定位；读不到 frame 树时会说明原因。Chromium 只要页面里任意一个 frame 属于别的扩展就拒绝 DevTools attach，不需要整页被接管。
- Chrome 主动 detach（例如 `target_closed`）不再立刻释放标签页租约：标签页还在、只是调试目标被丢弃或窗口被移动时，原会话保留 ownership，可重新 claim，其他会话仍然拿不到；标签页真的消失或主动 release 时才释放。
- detach 提示会翻译原因（DevTools 打开了、别的扩展抢占了调试器、用户取消了调试提示、标签页被关闭），标签页由本扩展关闭时还带上关闭方：`idle`、`chat <port>`、`cleanup <port>`、`disconnect <port>`。
- `chrome_doctor` 在标签页尚未 attach 时不再只报 `TAB_NOT_ATTACHED`：会返回标签页是否存在、是否已被 Chrome discard、能读到的其他扩展 frame 列表和下一步说明。

### 文档

- `docs/chrome-session-debugging.md` 补充 frame 诊断、租约保留和 detach 原因说明。

## [0.16.0] - 2026-11-24

### 新增

- 输入框支持用 `@` 选标签页：打 `@` 后菜单多出「Chrome 标签页」一组，列出本机 Chrome 里所有 http/https 页面（标题和网址），选中后消息里只多一行「[Chrome 标签页 #123] 《标题》 网址」，并用一条 `---` 分隔线和你自己写的话隔开。模型不用再靠 chrome_tabs 从标题里猜目标页面，少一次工具调用，也不会认错同标题的两个窗口。
- 选中标签页后仍然要先 `chrome_claim` 占用：一个标签页同时只归一个会话，多个 Harness 并存的规则不变。「先 claim、再 snapshot、TAB_NOT_OWNED 怎么办」这些说明写在运行期 skill 和 `chrome_claim` 的工具描述里，不再每次塞进用户消息，所以发送出来的内容保持一行，不会变成一大段提示词。
- 扩展没连接、浏览器正忙或读取超时时，`@` 菜单只显示一行可点击的提示（例如去设置页拿配对码），不影响文件、会话等其他 `@` 候选。发送时序列化失败会降级成只带 tabId 的引用，不会卡住发送。
- 设置页的只读服务新增 `list` 方法，供 `@` 菜单读取标签页。它只读列表，不占用标签页租约，也不会打断正在执行的工具调用。

### 文档

- README 增加「在对话里 @ 一个标签页」一节（中英文各一份）。
- 运行期 skill 说明：用户消息里出现 `[Chrome 标签页 #123]` 时直接用该 tabId，不要再用 chrome_tabs 猜页面。

## [0.15.1] - 2026-11-23

### 修复

- 修复运行期技能加载失败：技能对象缺少 DSH 技能契约要求的 `source` 字段，注册阶段能进入技能目录，加载时却报 `loaded skill "dsh-chrome-use" source must be a string`。现在补上 `source: 'runtime'`，安装插件后该技能可以正常加载。
- 增加回归测试，覆盖加载阶段对 `source` 字符串的要求。
- 增加构建产物校验：`npm run check` 现在会确认 `src/client.js` 与源码及 `package.json` 版本同步，避免发布时才被 publish workflow 的 `git diff --exit-code` 拦住。

## [0.15.0] - 2026-11-19

### 新增

- 自动关闭空闲标签页（默认关闭）：打开扩展弹窗的开关后，本会话用 chrome_open 打开、已经 release、并且超过设置的空闲时间（默认 30 分 0 秒，可设置 1 秒到 600 分钟）没有 Agent 操作的页面会自动关闭，避免任务结束后留下无人使用的标签页。每次对该页执行命令都会重新计时；还在调试、被 claim、用户自己打开的页面和其他 Harness 的页面都不会被自动关闭。
- 扩展弹窗增加「空闲标签页」开关，默认不勾选；勾选后才会自动关闭，取消后仍可用 chrome_cleanup 手动清理。旁边可以填分钟和秒，默认 30 分 0 秒，范围 1 秒到 600 分钟。自动关闭只处理 HTTP(S) 页面，不显示网页的 beforeunload 提示。
- 后台用 chrome.storage.session 记录活动时间，用 chrome.alarms 每分钟检查；扩展重载或 Service Worker 重启后仍能继续计时，浏览器完全退出后会清空记录。debugger 仍连接时不会误关。

### 文档

- 运行期 skill 指南补充空闲标签页的边界、计时和弹窗开关。

版本号遵循语义化版本。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。
扩展版本和 Harness 插件版本始终一起发布，数字保持一致。

## [0.14.0] - 2026-11-18

### 新增

- chrome_close 默认直接关闭标签页，不显示网页的 beforeunload 提示（例如“离开此网站？系统可能不会保存您所做的更改。”）。关闭时优先用 Target.closeTarget，不触发页面的离开确认；目标不可用时回退到 tabs.remove 并自动确认。传 force=false 可以让单个调用保留手动确认；返回值增加 forcedBeforeUnload，表示这次是否启用了强制关闭。
- chrome_cleanup 和 WebSocket 断开时的自动清理也使用同一规则；如果标签页已经 release，会短暂 attach 一次以便接收提示，再关闭。
- 扩展弹窗增加“关闭时不再确认”，默认勾选。勾选时 Agent 直接关闭，取消勾选后保留页面提示，由用户选择离开或取消；修改立即生效，无需重新连接。该设置只影响 Agent 主动关闭，不影响用户自己点关闭。

### 文档

- 运行期 skill 指南补充关闭时的默认行为、force=false 和扩展弹窗开关。

## [0.13.0] - 2026-11-18

### 新增

- chrome_keep_awake：长时间浏览器任务开始前调用，让 macOS 不因空闲息屏或空闲锁屏而中断。默认保持 30 分钟，可传 1-480 分钟；再次调用会续期，off=true 立即停止，Harness 退出时自动结束。
- 使用 `/usr/bin/caffeinate` 并绑定当前 Harness 进程，既不会在 Harness 崩溃后一直唤醒，也不会覆盖手动锁屏、合盖或公司电源策略。它只防止空闲锁屏，不能解锁已经锁定的屏幕。

### 文档

- 运行期 skill 指南补充 chrome_keep_awake 的调用时机、续期、停止和限制。

## [0.12.0] - 2026-11-18

### 新增

- chrome_cleanup：关闭本会话用 chrome_open 打开的标签页，避免一个任务结束后留下几十个标签页。dryRun=true 可以先看会关哪些，keep=[tabId] 保留指定的页面；只关本会话自己打开的页面，不会关用户自己打开的页面、只是 claim 的页面或其他会话的页面。任务结束时显式调用一次即可。
- WebSocket 断开时自动做同样的清理：只关闭本会话用 chrome_open 打开的标签页，用户自己打开的页面和其他会话的页面保持原样；重连不会误关。
- chrome_tabs 的输出增加 windowId，方便区分不同 Chrome 窗口里的标签页。

### 文档

- 运行期 skill 指南补充 chrome_cleanup、断线自动清理和「只清理自己打开的页面」的边界。

## [0.11.0] - 2026-11-18

### 新增

- chrome_emulate：不改 DOM，只改当前标签页的渲染条件。支持视口尺寸和 mobile（width/height 必须一起给）、deviceScaleFactor、colorScheme（light/dark）、reducedMotion、forcedColors、network（offline/slow-3g/fast-3g/online）、cpuThrottlingRate（1-20）、timezone 和 locale。用于响应式、深色模式、弱网/离线、慢设备和本地化检查；布局、媒体查询、页面脚本和截图都会跟着变。
- 每次调用只更新传入的字段，其余保持；chrome_emulate reset=true 清除全部。覆盖只在当前占用期间有效，chrome_release 或断开时会自动恢复，避免把用户的标签页留在手机尺寸或离线下。chrome_doctor 会显示当前覆盖。
- 部分 CDP 调用失败时会先清掉已经生效的覆盖，再返回 EMULATION_FAILED，避免留下半套设置。部分页面只在加载时读取设置，需要 chrome_history action=reload 后再生效。

### 文档

- 运行期 skill 指南补充 chrome_emulate 的用法、reset 和重载说明。

## [0.10.0] - 2026-11-13

### 新增

- chrome_doctor：页面健康检查。不传 tabId 时报告连接、端口、扩展版本、插件版本和部署允许的工具；传 tabId 时再报告页面 URL、文档就绪状态、弹窗、验证码/人机校验、旧 ref、已执行动作数、控制台错误和未完成请求。不能确定为什么点不动时先查它。
- chrome_wait_response：等待某次网络响应（urlContains、method、status 组合），可读取响应体，替代「反复轮询 chrome_network」。
- chrome_assert：确认页面满足某个条件（元素可见/消失、选择器、文字、网址、predicate、networkIdle），默认立即返回，可短暂轮询；不满足时返回 ASSERT_FAILED，避免下一步靠猜。
- chrome_content：按 selector 读取一块页面正文，输出 markdown、纯文本、HTML 或 JSON 大纲，maxChars 限制长度。
- chrome_scrape：用 `name: selector` / `name: selector@attr` 字段表静态抽取结构化数据；给容器 selector 时逐容器重复。
- 同源 iframe 与 open shadow DOM 支持：快照/查找会给子框架元素标 frame=true，点击和填写的坐标会自动换算到顶层视口；content、scrape、wait、assert 的选择器能穿透 open shadow DOM。
- 快照和 chrome_doctor 增加 challenge 字段，识别 Cloudflare、reCAPTCHA、hCaptcha、Turnstile 等验证码/人机校验，提示交给用户处理。
- 动作历史：chrome_history 不传 action 时列出本会话在该标签页执行过的工具、目标、是否可能已发送输入和失败码；不记录输入文字、表达式、predicate 和文件路径。

### 变更

- 所有失败都带结构化字段：错误消息第二行为 `Failure: {"code","actionSent","retry","hint"}`。actionSent 说明输入是否可能已经生效（null 表示不确定），retry 给出下一步建议（snapshot/claim/other-tab/wait/inspect/user/fix-args/fix-page/none），hint 是一句可执行的下一步说明。扩展、bridge 和工具结果三层都会保留这组字段。
- 部署可以用 DSH_CHROME_USE_ALLOWED_ACTIONS 限制可用工具（逗号分隔短名，如 snapshot,tabs,click）；设置后未列出的工具返回 ACTION_NOT_ALLOWED；诊断类工具（chrome_setup/status/pair/doctor/report）始终可用，chrome_status 和 chrome_doctor 显示允许清单。

### 文档

- 运行期 skill 指南补充新工具、结构化失败字段、同源 iframe/shadow DOM 说明和动作开关。

## [0.9.4] - 2026-11-13

### 变更

- 设置页里的 Star 提示改成和扩展弹窗一致的文案：「喜欢这个插件？点个 Star，让更多人发现它 ⭐」。

## [0.9.3] - 2026-11-12

### 新增

- 弹窗在配对码输入框下方增加「使用帮助（Help: install and pair）」链接，指向 README 的安装与配对章节，方便从 Chrome 应用商店直接安装、不知道配对码从哪来的用户找到说明。

## [0.9.2] - 2026-11-12

### 文档

- README 精简为「安装」和「多个 Harness 同时连接」两部分，去掉能力清单等后面的章节，并在下面补一版英文 README。

## [0.9.1] - 2026-11-12

### 变更

- 弹窗把 Star 提示移到标题下方、分隔线上方，打开就能看到；底部只保留「本机连接 · 不上传到插件作者的服务器」。

## [0.9.0] - 2026-11-12

### 新增

- 扩展最多保存 10 个 Harness 连接（原来 4 个）；自动端口扩展到 18791、18793..18801，仍然跳过 18792。
- 弹窗的每个连接改成独立圆角卡片，并带自己的边框和底色，条目之间不再连成一片。
- 连接失败的长错误不再直接铺在行里：状态行只显示「未连接」加一个红色「!」图标，悬停可看原因，点一下展开完整说明和「Harness 可能已离线或还没启动」的提示。
- 可以给 Harness 起显示名：启动时设置 `DSH_CHROME_USE_NAME`（例如 `Codex`），弹窗显示「Codex · 18793」；不设置就只显示端口。名字只用于显示，不影响路由。
- 连接列表超过一屏时可以滚动。

### 变更

- 弹窗标题改为「连接你的所有 Harness 与浏览器」。

## [0.8.0] - 2026-11-12

### 新增

- Harness 之间可以互相留言。新增 `chrome_send_message` 和 `chrome_messages` 两个工具：不填 `to` 是发给所有 Harness 的留言板，填端口（如 `"18793"`）只发给那个 Harness；每个连接按自己的游标读取，读过的消息不会重复出现。
- 留言由扩展统一保存，TTL 10 分钟、最多 100 条；每个连接每分钟最多发 20 条，单条最多 800 字。断开重连后 10 分钟内可以补收离线期间的消息，重载扩展不丢。
- 有新留言时，扩展会推给对应连接；Harness 在下一次任意 `chrome_*` 工具结果里看到一行未读提示，再用 `chrome_messages` 读取正文。不需要弹窗，也不改变标签页租约规则。

### 修复

- 修掉 0.7.2 文档提交里残留的合并冲突标记，恢复 0.6.8 到 0.7.2 的完整更新日志。

## [0.7.2] - 2026-11-12

### 文档

- 说明未占用标签页的两个检查层级：Harness 占用表返回 `TAB_NOT_OWNED`（可带 Chrome detach 原因后缀），扩展侧租约丢失返回 `TAB_NOT_LEASED`；验收清单按此更新。
- 补充 HTML5 拖拽源定位说明：拖拽源在快照里可能显示为 `role=group`、名称为空，应从快照上下文确认后把 `ref` 传给 `chrome_drag`，不要按名称查找，也不要把任意 `group` 当成拖拽源。

## [0.7.1] - 2026-11-12

### 变更

- 配对码有效期从 2 分钟延长到 10 分钟，生成新码仍会让旧码立即失效。
- 扩展弹窗的连接错误提示移到配对码输入框正下方，不用滚到弹窗底部才能看到。

## [0.7.0] - 2026-11-12

### 新增

- 支持多个 Harness 同时连接同一个 Chrome。每个 Harness 用独立端口，扩展分别保存配对令牌；不同 Harness 可以同时操作不同标签页。
- 扩展统一管理标签页占用。跨 Harness 争抢同一标签页时立即返回 `TAB_OWNED_BY_ANOTHER_HARNESS`，不跨 Harness 排队。
- 支持 `DSH_CHROME_USE_PORT` 自定义端口。设置时严格使用该端口；未设置时自动从上次成功端口、18791、18793..18799 中选择，跳过 18792，并记录到 `port.json`。
- 配对码改为 8 位字母数字，包含实际端口；新扩展自动识别端口。旧版纯数字兼容码仍保留给 18791 的旧扩展。

### 变更

- 扩展最多保存 4 个 Harness 端口，弹窗会列出每个端口的连接状态，可单独连接或忘记。
- 原生清理失败时，标签页进入隔离状态（`TAB_LEASE_QUARANTINED`），重载扩展后才能重新占用。
- 弹窗只保留配对码输入框和连接按钮，删掉长篇使用说明和「Harness 端口」输入框；端口由配对码携带。
- 设置页的 Star 文案改为「喜欢这个插件？去 GitHub 点个 Star」。

### 修复

- `chrome_hover` 支持 `selector` 参数；之前只接受 ref 或坐标，传 selector 会报 `HOVER_TARGET`。
- `chrome_drag` 用 `toText` 定位放置目标时，先给解析出的目标打上内部标记再投放；页面在拖拽过程中改写文字不再导致找不到目标。
- 页面跳转后清空上一个文档遗留的未完成网络请求，`wait` 的 `networkIdle` 不再被旧请求卡到超时。

## [0.6.8] - 2026-11-12

### 变更

- README 的「当前限制」从长段落改成逐条列表，每条以加粗短标签开头。只调整排版，事实和技术结论没有变化；扩展与插件功能与 0.6.7 完全相同，没有行为变化。

## [0.6.7] - 2026-11-11

### 新增

- 设置页在插件版本下方增加一行超链接：“觉得好用？点个 Star ⭐ 这对我们很重要”，点击跳到仓库主页。
- 扩展弹窗底部增加超链接：“喜欢这个插件？点个 Star，让更多人发现它 ⭐”。
- 内置技能在用户同意提交 issue 后，会再问一句要不要顺便点个 Star；只有用户同意才打开仓库页面，不代替用户点。

## [0.6.6] - 2026-11-11

### 新增

- 新增 `chrome_report`：工具意外失败、且用户同意后，生成预填的 GitHub issue 链接。内容只包含工具名、错误信息和版本（插件、扩展、系统、Node）；网址会去掉查询参数，提交由用户自己完成。
- 内置技能增加「出错时」流程：先处理可自愈的错误码（`STALE_ELEMENT`、`TAB_BUSY`、`PAGE_HIDDEN` 等），再向用户确认是否反馈，不自动提交 issue。

## [0.6.5] - 2026-11-09

### 变更

- npm 发布包现在包含本更新日志（`CHANGELOG.md` 加入发布文件清单）。
- 版本号同步到 0.6.5；扩展功能与 0.6.4 完全相同，没有行为变化。

## [0.6.4] - 2026-11-09

### 新增

- 支持页面动态创建、从未挂到 DOM 的 `input[type=file]`：先用 `chrome_click` 带 `chooser: true` 拦截文件选择框（点击前就开启拦截），再用 `chrome_upload` 带 `chooser: true` 注入文件，页面照常收到 `change` 事件。支持多文件；`cancel: true` 可主动取消；30 秒没人消费会自动取消，标签页不会卡死。
- 上传结果新增 `chooserMode`、`frameId` 和 `bytes`（文件大小由 Harness 侧读取，扩展不读文件内容）。
- 扩展弹窗新增「前台模式」开关，默认开：
  - 开：点击、输入前把浏览器窗口抬到最前，页面一定能收到输入，但会抢走当前应用的焦点。
  - 关：只在 Chrome 自己的窗口里切换当前标签页，不抢焦点；窗口被最小化或完全遮挡时返回 `PAGE_HIDDEN`，不会偷偷弹窗。

### 变更

- 点击、输入、拖拽不再无条件调用 `Page.bringToFront`。后台静默模式改用 `chrome.tabs.update` 切换当前标签页，窗口焦点保持不变。
- `chrome_upload` 的 `ref` 改为可选，新增 `chooser`、`cancel`、`timeoutMs`；`chrome_click` 新增 `chooser`。
- 跨标签页的输入锁仍然串行执行，但只负责“切当前标签页”，不再和窗口焦点有关。
- 技能文案和工具说明同步两种上传方式与两种运行模式。

### 修复

- 输入类命令取消时统一返回 `COMMAND_CANCELED`，不再泄漏 `This operation was aborted` 这类 DOMException 文案。
- `src/client.js` 的构建版本号随 package.json 同步，发布工作流的 `git diff --exit-code` 校验不会再失败。

## [0.6.2] - 2026-11-06

### 修复

- 标签页相关工具在 Chrome 拒绝调试某个页面时，返回具体标签 ID、失败阶段和地址，而不是只有一句 attach 失败。

## [0.6.0] - 2026-11-05

### 新增

- 多个 Harness 会话并行操作不同标签页：按标签页占用（`chrome_claim` / `chrome_release`）、重叠调用返回 `TAB_BUSY`、输入类操作共用一把锁。
- 读取页面正文（`format="text"` / `markdown`）、按 `requestId` 读取网络响应体、查看 Chrome 下载记录。

## [0.4.1] - 2026-11-02

### 修复

- alert/confirm/prompt 不再卡住后续操作；文本类 ref 的定位；network-idle 等待的判定。

## [0.4.0] - 2026-11-02

### 新增

- 多文件上传、网络空闲等待、页面导出 PDF。

## [0.3.0] - 2026-11-02

### 新增

- 滚动和滚动到元素、前进/后退/刷新、整页和元素截图。

## [0.2.0] - 2026-11-02

### 新增

- 第一批浏览器交互：点击（含双击、右键）、填写、按键和组合键、悬停、拖拽、下拉选择、等待页面状态、视口截图。

## [0.1.13] - 2026-11-01

- 已连接后隐藏用法说明；文档推荐 GitHub 安装，并提示 npm 镜像可能延迟。

## [0.1.12] - 2026-11-01

- 安装步骤更醒目；已连接时精简弹窗内容。

## [0.1.11] - 2026-11-01

- 修复发布工作流上传 tarball 时使用的相对路径。

## [0.1.10] - 2026-11-01

- 修复发布工作流校验 main 的方式（拉取 main 时不带 tags）。

## [0.1.9] - 2026-11-01

- 插件内置同名运行时技能 `dsh-chrome-use`，安装插件即带使用说明。

## [0.1.8] - 2026-11-01

- 未连接时设置页优先显示安装和配对步骤。

## [0.1.7] - 2026-11-01

- 改为从 Chrome 应用商店安装扩展。

## [0.1.6] - 2026-11-01

- 修复多行 `chrome_evaluate` 和 `chrome_fill` 文本被破坏的问题。

## [0.1.5] - 2026-10-28

- 新增 `chrome_close` 关闭本会话打开的标签页。
- `chrome_open` 打开的标签页自动进入同名 Chrome 标签页组。
- 设置页可以直接生成配对码。

## [0.1.2] - 2026-10-28

- 设置页加入扩展安装指引和版本检查。

## [0.1.1] - 2026-10-28

- 首个版本：持久配对、基础浏览器控制、设置页显示连接状态，并建立基于正式标签的 npm 发布流程。

## 未发布的版本号

- 0.5.0：只作为内部版本号出现，功能随 0.6.0 一起发布。
- 0.6.3：只在开发分支上使用，功能随 0.6.4 一起发布。
