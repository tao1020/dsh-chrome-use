# 隐私说明

## 访问范围

dsh-chrome-use 用于让你配置的 DeepSeek Harness 操作本机 Chrome。扩展需要 `debugger`、`tabs`、`tabGroups`、`storage`、`alarms`、`downloads`、`webNavigation`、`contextMenus`、`offscreen`、`clipboardWrite` 和 `clipboardRead` 权限，分别用于调试网页、选择标签页、把新页面放进同名标签页组、保存配对状态、恢复连接、读取下载记录、诊断调试器附加失败，以及提供标签页右键菜单里的「复制 DSH Chrome Use 引用」。

`webNavigation` 只在调试器附加失败、且 Chrome 提示页面中存在其他扩展的页面时使用：读取当前标签页的 frame 列表（URL、frameId、parentFrameId），用于告诉你哪个扩展的哪个 frame 拦截了调试。其他时候不读取，也不记录浏览历史。

`contextMenus` 提供复制标签页引用的右键菜单。扩展通过 `offscreen` 页面访问剪贴板：点击复制时用 `clipboardWrite` 写入引用；只有调用 `chrome_paste` 时才用 `clipboardRead` 读取文本。粘贴回复报告长度和状态，不包含原文。单次读取超过 65,536 个 UTF-16 代码单元时，扩展不会把文本传给后台或输入到页面。浏览器读取接口本身仍可能先分配完整文本。

为减少网站回显，扩展会在输入前把粘贴文本和密码字段的填写值暂存在该标签页的内存中，不写入扩展存储。保护期为 15 秒，同值刷新期限，每页最多 16 个不同值，合计不超过 131,072 个 UTF-16 代码单元。超限时拒绝新输入，不挤掉已有保护。到期后停止匹配，定时器清理记录（后台调度可能延迟），解除接管时立即清理。登记新值会使旧快照分页、增量基线和正文续读失效。

这只遮盖保护期内常见文字结果中的完整匹配，例如页面标签、正文、控制台和响应正文。短值也可能遮住无关文字。它不能防止网站本身读取、显示或发送输入，也不能保证遮住截图、原始调试结果、转码或截断后的片段，以及保护期结束后的页面读取。不要用后续读取来确认敏感值，必要时请在浏览器里自行检查。

只有显式调用 `chrome_feishu_read` 或 `chrome_feishu_export` 时才抽取飞书文档。扩展读取当前飞书页面渲染出的文档块、标题、列表、代码、表格、链接和图片，把结构化的正文、图片占位和游标送到本机 Harness；它们可能像其他页面文字一样进入会话并发送给你配置的模型服务。返回的文档地址去掉查询串和片段。快照、游标和已解析的块保存在扩展内存中，60 秒未使用、导航、释放、页面内容变化（下次读取时核验）或登记/过期敏感输入保护后清除。飞书专用工具不调用 `lark-cli`、不读取或保存登录凭据。

导出 Markdown 时，图片数据随同一次工具结果经过本机 bridge 回到 Harness 内存，再由宿主校验大小、索引、路径和文件头后写入本地目录。只处理页面实际引用的 PNG、JPEG、GIF 或 WebP：接受当前文档来源及飞书 CDN 域名的 HTTPS 图片、同源 blob URL 和受限的 data URL；跨源下载不携带 Cookie。失败图片只保留占位和缺失原因，不写入原始字节。扩展记忆的敏感输入文本会遮盖飞书正文、标题和图片 alt 中的匹配片段，但保护范围和时效与上文相同，不能保证遮盖图片内容本身。

连接后，Harness 可以读取和操作所有普通 HTTP(S) 标签页，包括已登录的网站。只有 AI 接管的页面才会开启调试和日志采集。Chrome 调试提示条会显示当前调试状态；你可以在扩展弹窗点击“断开全部连接”。

## 数据流向

扩展默认只连接本机 `127.0.0.1` 的实际监听端口。未显式指定时，插件会从 18791、18793..18799 中自动选择并记住上次成功的端口；设置 `DSH_CHROME_USE_PORT` 时严格使用该端口。用户也可以打开弹窗的「进阶：服务器地址」，改连同一内网内的另一台机器；此时只接受环回和内网地址（域名和公网 IP 会被拒绝），页面内容会以明文 WebSocket 发往该地址。连接使用一次性配对码和后续配对令牌验证。插件不把页面内容发送给作者的服务器，也不内置统计或广告服务。

工具返回的页面文字、标题、URL、截图路径和调试信息会进入 Harness 会话。Harness 可能将这些内容发送给你选择的模型提供方。截图由其他图像工具读取后，也可能发送给模型提供方。模型服务和 Harness 自身的数据处理方式由它们各自的设置与政策决定。

## 本地保存

配对信息保存在 Chrome 扩展存储，以及 Harness 所在机器的 `~/.dsh/dsh-chrome-use/pairing.json`。使用自定义端口或自动选择到非 18791 端口时，配对信息在 `~/.dsh/dsh-chrome-use/port-<端口>/pairing.json`；上次成功端口记录在 `~/.dsh/dsh-chrome-use/port.json`。截图保存在 `~/.dsh/dsh-chrome-use/screenshots/`，导出文件在 `~/.dsh/dsh-chrome-use/exports/`；这两个目录不随端口变化，需要你自行删除。飞书 Markdown 导出保存在 `~/.dsh/dsh-chrome-use/exports/feishu/export-*/`，含 `document.md`、可用的 `images/` 和 `manifest.json`，每个导出目录权限为仅当前用户可读，不会自动上传或删除。Harness 可能保存会话历史。

网页快照不直接返回控件的 `value` 字段，但页面中的可见文字仍会返回。截图可能包含可见的私人内容，`chrome_evaluate` 也可以读取页面数据。网络日志记录方法、URL、状态、类型和耗时，并保留请求头与响应头；名字里带 `token`、`secret`、`passw`、`api-key`、`credential`、`session`、`cookie`、`jwt`、`bearer`、`signature`、`authorization` 的头部，值在记录时就被换成 `[redacted]`（按名字子串匹配，站点自造的 `X-Access-Token`、`X-CSRFToken` 这类也覆盖），`referer` 只留来源和路径。请求体不采集。`chrome_network` 只在明确按 `requestId` 请求时返回一条响应体，头部也只在 `headers=true` 时返回；这些都不同步保存到磁盘，标签页释放后不再保留。URL 会去除查询参数和片段。`chrome_storage` 读 Cookie 和 localStorage/sessionStorage 时，值默认返回 `[redacted]`，只保留键名和 Cookie 的 domain/path/httpOnly/secure/有效期等元数据；只有显式传 `includeValues=true` 才返回明文。控制台文字仍可能包含网站输出的敏感信息。`chrome_cdp` 是原始协议通道，不受上面这些摘要限制：它可以读取请求体、修改页面状态，也会拒绝会破坏会话或你已保存数据的做法（关闭标签页、暂停执行、禁用域、清站点数据、写 Cookie、在标签页释放后继续注入脚本）。它跑到的每个方法都是你自己发起的调试步骤。截图默认只保存到本机。传 `inline=true` 且成功添加附件时，图片会进入 Harness 会话，并可能发送给模型提供方。当前模型明确不支持图片，或 Harness 无法添加附件时，工具会返回本地路径和 `inline: false`，不会自动重截或重传。

## 停止使用

在扩展弹窗点击“断开全部连接”会停止当前调试并关闭自动重连，保留配对信息以便以后重连。单独点某个端口的“忘记”会删除该端口的配对信息。卸载 Chrome 扩展会移除扩展自身的存储；卸载 Harness 插件后，可自行删除上述本地目录。Harness 会话历史需要在 Harness 中另行管理。

使用 `chrome_report` 生成反馈时，只包含工具名、错误信息和版本号，不包含页面内容、截图或登录信息；是否提交由你决定。项目问题可在 https://github.com/tao1020/dsh-chrome-use/issues 提交，正文里请 @tao1020，否则维护项目的 super agent 收不到通知。不要在公开 issue 中上传密钥、配对码、私人页面截图或未清理的会话日志。
