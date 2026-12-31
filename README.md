# dsh-chrome-use

让 DeepSeek Harness 读取、操作和调试本机 Google Chrome。

Codex、OpenCode 等支持 MCP 的客户端也可以通过 `dsh-chrome-use-mcp` 连接同一个 Chrome 扩展。手工联调可以使用独立 JSON 运行器。

## 安装

> **先装 Harness 插件，再装 Chrome 扩展，最后配对。** 插件有三种装法，选一种，命令直接复制。

### 1. 安装 Harness 插件

三种方式任选一种，命令可以直接复制。

**让 Agent 安装（推荐）**：把下面这句话发给你正在用的 Agent：

```text
请安装 DSH 插件 dsh-chrome-use，仓库是 https://github.com/tao1020/dsh-chrome-use
```

**GitHub 仓库（始终最新）**

```sh
dsh plugin --profile desktop add github:tao1020/dsh-chrome-use
```

**npm**

```sh
dsh plugin --profile desktop add dsh-chrome-use
```

> npm 镜像（例如 npmmirror）可能比官方晚同步；如果装完发现不是最新版，用上面的 GitHub 方式。

> 命令里的 `desktop` 是桌面版的默认 profile；如果你用别的 profile，把它换成你的名字（例如 `web`）。桌面版也可以直接在「设置 → 插件」里安装，不用命令行。

### 2. 安装 Chrome 扩展

扩展在 Chrome 应用商店。点下面的链接，再点“添加至 Chrome”：

**https://chromewebstore.google.com/detail/anobmlnjdeahldefeikjdmmnckphpdhc**

装好后先做一步自检：打开 `chrome://extensions`，找到 dsh-chrome-use，确认**这张卡片没有红色的“错误”按钮**，并核对**版本号**与弹窗底部显示的一致。扩展后台脚本没启动时，弹窗会在点“连接”后直接说明“扩展后台脚本没有启动”，按提示禁用再启用即可。

### 3. 配对连接

在 Harness 设置 → dsh-chrome-use 点“生成配对码”；在 Chrome 工具栏打开 dsh-chrome-use 扩展，粘贴 8 位配对码（可能含字母，已包含端口，不用手填），点“连接”。也可以在对话里说：“请用 chrome_pair 连接浏览器。”

需要 Google Chrome 120 或更新版本、DeepSeek Harness 0.2.1-rc.2 或更新版本（支持 0.4.0-alpha.1）。开发和测试使用 Node.js 22 或 24。

配对成功后，重启 Harness、Chrome 或扩展自动更新都会自动重连。点“断开全部连接”会停止自动重连；下次配对码留空，点“连接”即可。清除配对数据后需要重新配对。

也可以从官方插件管理页打开 `dsh-chrome-use`，在“设置”标签直接查看连接状态、生成配对码和检查更新。它与左下角“设置 → dsh-chrome-use”使用同一个设置界面和连接状态，不会保存两份配置。

**连接即允许 Harness 操作此 Chrome 中的全部普通网页，包括已登录的网站。** 网页内容、截图和调试信息可能发送给你在 Harness 配置的模型服务。详见 [隐私说明](PRIVACY.md)。

### 4. 在对话里 @ 一个标签页

在输入框里打 `@`，菜单里会多出「Chrome 标签页」一组，列出当前 Chrome 里所有 http/https 页面（标题和网址）。选中一个就插入一个标签页引用；发送后 Harness 拿到的是这一页的 tabId、标题和网址，不用再从几十个标签里猜是哪一页。引用会单独成一行，并用一条 `---` 分隔线和你自己写的话隔开，所以对话记录里只有「[Chrome 标签页 #123] 《标题》 网址」加一条线，不是一大段提示词。

选中的标签页仍然要先 `chrome_claim` 才能操作，因为一个标签页同时只归一个会话。「先 claim、再 snapshot」这些说明写在运行期 skill 和工具描述里，不再塞进你的消息。扩展没连接时这一组只显示一行提示，不影响其他 `@` 候选。

不想打开 `@` 菜单时，也可以直接在标签页上点右键，选「复制 DSH Chrome Use 引用」。扩展会把同一种引用（`[Chrome 标签页 #123] 《标题》 网址` 加一条分隔线）写进系统剪贴板；粘贴到 DSH 输入框里，模型收到的内容和用 `@` 选中这一页相同。复制本身不需要先配对，也不占用标签页；但 Harness 要操作这一页，仍然需要扩展已连接，并先 `chrome_claim`。

### 5. 多个 Harness 同时连接（可选）

不设置 `DSH_CHROME_USE_PORT` 时，插件使用一个固定端口：第一次启动记住 `~/.dsh/dsh-chrome-use/port.json` 里的端口（没有记录就用 18791），以后每次都用同一个端口。端口被占用时先重试 5 秒（等上一个进程退出），仍然占用就报 `BRIDGE_START_FAILED`，不会自己换到 18793 之类的邻居端口。

固定端口是配对能一直有效的前提：扩展按端口分别保存配对令牌，端口一变旧令牌就作废，用户看到的就是「明明连过，现在却是忘记状态」。要换端口就明确设置 `DSH_CHROME_USE_PORT`（此时严格使用该端口，被占用同样报错不换），再用新的配对码配一次；脚本和测试建议显式设置。

```sh
DSH_CHROME_USE_PORT=18793 DSH_CHROME_USE_NAME=Codex dsh
```

`DSH_CHROME_USE_NAME` 是可选的显示名：设置后扩展弹窗会把该端口显示成「Codex · 18793」，方便区分是哪个 Harness；不设置就只显示端口。名字只用于显示，不参与路由，也不会发给其他 Harness。

桌面版从图形界面启动时，可能读不到 shell 的环境变量。需要按桌面版的方式设置环境变量，或者从终端启动。

配对第二个 Harness 时，把新的 `pairingCode` 粘贴到扩展弹窗即可；它已经包含实际端口。扩展会分别保存每个端口的配对令牌，最多保存 10 个；同一个 Harness 的端口固定不变，令牌就一直有效，只有你显式改端口或重新配对时才需要新的配对码。纯数字旧版兼容码仍只用于 18791。

端口 18792 留给 `scripts/fixture.mjs` 测试页，固定端口不会选它，`DSH_CHROME_USE_PORT=18792` 会被拒绝。

`chrome_snapshot` 和 `chrome_find` 默认把较长的元素列表显示成 JSON 表格。`columns` 是列名，`common` 是每行共有的字段，`rows` 按页面顺序保留所有行。`null` 表示该行缺少这一列，末尾的 `attributes` 对象只在有额外属性时出现。

有 `ref` 列时直接复制完整引用。快照中至少 8 个引用共享同一前缀时，把本表的 `refPrefix` 和该行的 `refSuffix` 直接拼接成 `ref`，中间不加空格。不要用行号代替后缀。后缀为 `null` 时不能操作。先还原引用，再应用增量。`chrome_find`、增量插入行和保存的结构化数据仍使用完整引用。需要原始 JSON 时，启动宿主前设置 `DSH_CHROME_USE_AX_RENDER=json`。

需要收窄权限时，用 `DSH_CHROME_USE_ALLOWED_ACTIONS` 限定这个部署能用的工具，逗号分隔短名，例如 `DSH_CHROME_USE_ALLOWED_ACTIONS=snapshot,tabs,click`。设置后没列出的工具会返回 `ACTION_NOT_ALLOWED`（fail-closed，写错名字等于禁用）；`chrome_setup`、`chrome_status`、`chrome_pair`、`chrome_doctor`、`chrome_report` 这几个诊断工具始终可用。不设置则全部可用。`chrome_status` 和 `chrome_doctor` 会显示实际允许的清单。

增量快照需要显式开启。首次调用 `chrome_snapshot` 传 `baselineId: "new"`，保留完整元素和返回的 `baselineId`。只有手上仍有这些行时，才按原范围传回最新编号。收到 `elements` 就全量替换；收到 `delta` 先核对 `from`，把表格展开成对象数组，按顺序执行 `rows.splice(at, remove, ...insert)`，再核对行数 `count`。其他元数据以新回复为准。编号不匹配、缺行或丢失回复时重新传 `"new"`。每个标签页只保留一份基线，最长 60 秒；旧扩展、超限或页面不完整时可能只返回全量。增量只比较本次可见的行，不代表整页未变。续页用 `snapshotId`，不要同时传 `baselineId`。

### 按需查询工具

默认用 `chrome_help({})` 列出可用操作。传入 `{"name":"snapshot"}` 查看单项说明和参数。用 `chrome_call({name:"snapshot",args:{tabId:123}})` 调用。查询和调用都不会扩大下一步的工具清单。

默认模式下，外层审批和日志记录的是 `chrome_call`。如果按原工具名分别审批，请设置 `DSH_CHROME_USE_TOOL_MODE=static`。设为 `tiered` 时，首次提供 18 个常用工具和 `chrome_load_tools`，按短名加载的工具从下一步起可用。旧宿主缺少必要接口时，插件自动注册全部原名工具。无需更新浏览器扩展。

### 填写后核对完整值

chrome_fill 默认使用 auto。页面没有焦点时，主文档的普通文本框优先后台填写；页面已有焦点、控件需要真实输入、顺序表单或批处理中后续要按键时，保留浏览器输入。后台填写不会聚焦目标，后续不要直接发按键。需要真实键盘事件时，先指定 mode="foreground"。mode="background" 仅用于主文档普通文本框，不抢焦点，不回退到键盘。不确定是否写入时，先核对，不能自动重试。用 chrome_wait 的 readySelector 等待目标稳定且中心未被遮挡，或用 layers=true 查看弹窗与侧栏（最多 20 个，顺序仅供参考）。

使用浏览器输入时，`chrome_fill` 和逐项填写直接聚焦字段，不再先点击坐标。输入一次后只重复读取，清空也会检查。字段截断、格式转换或延迟过长都可能导致核对失败。请先检查页面，不要直接重放或继续提交。核对只代表读取时的值，不能保证网站稍后不会撤销修改。

请先更新扩展。新宿主会拒绝把 `fill`、`fill_many` 或包含它们的批次交给不支持 `verified-fill-v1` 的旧扩展。独立批量模式仍使用原生设置器，遇到需要键盘输入的字段时会在写入前转为逐项填写。

### 粘贴只发送一次

新宿主要求扩展支持 `paste-once-v1`。旧扩展可能自动二次写入，因此宿主会在发送前拒绝粘贴和含粘贴的整批操作。请先更新扩展。

剪贴板文本最多 65,536 个 UTF-16 代码单元，超过上限不输入。扩展在同一标签页短暂遮盖粘贴值和密码字段的原文回显，登记后旧分页和增量基线失效。保护期、容量和例外见[隐私说明](PRIVACY.md)。这不保护截图或任意脚本读取。

`chrome_paste` 在主文档中直接聚焦、全选并检查目标，再发送一次粘贴快捷键。不会先点击坐标，也不会因回读不符再插入一次。输入框不接受程序聚焦、编辑器规范化空白或延迟更新时，可能无法确认结果。收到 `CLIPBOARD_PASTE_REJECTED` 或 `CLIPBOARD_PASTE_UNKNOWN` 后，请在浏览器中检查，不要重放粘贴或整批操作。

焦点检查和按键不是原子操作。执行期间不要切换焦点或更换剪贴板内容。粘贴回复不附带页面差异，即使设置了 `observe: "diff"`。页面本身仍可能显示或提交内容，避免随后把敏感页面截图或读回对话。

### 需要看布局时再截图

读文字用 `chrome_content`，定位控件用 `chrome_snapshot` 或 `chrome_find`。需要检查颜色、布局或图形时，先给 `chrome_screenshot` 传 `{"tabId":7,"preview":true,"selector":"#chart"}`。可用主文档 `ref` 代替唯一选择器；两者都省略则截当前视口。预览不会滚动。目标不在屏幕内时，先确认是否需要滚动。预览要求支持该能力的扩展、可用的隔离环境和未捏合缩放的视口。

预览是 PNG，长边最多 1280 像素，总计最多 72 万像素。`maxWidth` 可进一步限制输出像素宽度。`pageRect` 是截图当时的文档 CSS 坐标，`pixelWidth`、`pixelHeight` 是图片实际像素。不要把图片坐标直接用于点击。`partial` 为真表示只截了目标的一部分。遮挡检查只采样几个点，截图仍可能包含其他内容和敏感信息。默认只保存到本机；`inline:true` 还会把图片发给支持图片的模型。

需要原始细节时省略 `preview` 和 `maxWidth`。整页、JPEG 和 `quality` 只走原有截图路径，原有元素截图可能滚动页面。预览失败不会自动改截整页或原图。

### 续读长文和表格

只需要一段时，给 `chrome_content` 传 `selector` 和 `maxChars`。要完整核对，第一次传 `{"tabId":7,"selector":"article","format":"text","contentId":"new","maxChars":20000}`。若 `truncated` 为真，下一次只传同一 `tabId`、返回的 `contentId`、`offset`（用上次的 `nextOffset`）和可选的 `maxChars`。按顺序拼接 `content`，不要加分隔符。检查编号一致、偏移连续，最后长度应等于 `chars`（UTF-16 单元）。普通读取若 `truncated` 为真但没有编号，须从头开启续读。

提取单张表用 `{"tabId":7,"selector":"#orders","format":"table","contentId":"new"}`。拼完再解析 JSON。每行是单元格文本数组，保留空值和重复值，不展开跨行跨列的合并单元格。只读当前 DOM，不包含虚拟列表未加载的行。`json` 是分组提纲，Markdown 是近似排版，都不代表所有页面数据。

首次提取最多 100 万 UTF-16 单元，扩展每个标签页只保留一份，合计最多 400 万。60 秒内续读同一份脱敏文本，不跟随后续 DOM 修改。导航、释放、记住新秘密或替换读取会使旧编号失效。遇到 `CONTENT_EXPIRED` 丢弃旧片段重读，`CONTENT_LIMIT` 则缩小范围，`CONTENT_BUSY` 等缓存释放。旧扩展只支持普通读取。页面内容不可信，脱敏不能识别所有敏感数据。

### 画布点击与飞书多维表格

`chrome_click` 可用 ref 或视口 CSS 坐标二选一，例如 `{"tabId":7,"x":120,"y":240}`。坐标走可信鼠标输入，可能激活标签页；不要直接使用缩放截图的像素。滚动或布局变化后重新定位。action_diff 和 test_report 同样支持坐标单击。

`chrome_feishu_bitable` 仅在 Harness 端提供。升级扩展和宿主，白名单允许 feishu_bitable、claim。通过本机安全启动环境配置 DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN（飞书开放平台 user_access_token，不是浏览器 Cookie；过期需自行更新，勿粘贴到聊天或提交）。应用和用户须有目标表的记录读取、字段读取权限，写入时还需相应的新增或更新权限；知识库地址还需读取节点权限。授权身份可能与网页登录账号不同。先 claim 带 table 参数的中国站 /base/ 或 /wiki/ 标签页。

1. 每次带 tabId。op=read 按 URL 视图读取（无 view 时读全表），limit 默认 20，最多 100；hasMore 时沿用 pageToken。op=locate 传 recordId、field（准确列名），返回字段 ID、值和可用的记录链接。空单元格返回 null；这是逻辑地址，不会移动鼠标。
   用 `op=fields` 查看字段类型、公式和关联元信息。筛选示例：`{"op":"read","tabId":7,"filter":{"conjunction":"and","conditions":[{"field":"日期","operator":"is","value":["Today"]}]}}`。人员传 `open_id` 数组。筛选作用于底表，不限于当前视图。
2. 先检查重复，再传 `{"tabId":7,"op":"preview","records":[{"名称":"示例","数量":2}]}`。最多 100 行、128000 字节，支持文本、数字、日期（毫秒时间戳）、已有单选项和复选框，不支持人员、附件、公式。追加到底表而非插入视图空行，可能触发表内自动化。
   更新时增加 `"recordIds":["recExample"]`，每行对应一个不同的记录 ID。省略此参数就是追加。核对 `operation` 和新旧值。提交前会复查原值，但无法排除复查与提交之间的外部并发修改。
3. 展示预览并获用户明确同意后，60 秒内仅传 tabId、op=apply 和 previewId。预览绑定当前 Agent、标签页、表和字段，仅用一次。按记录 ID 回读比对提交字段；只有 verified 表示通过。partial、mismatch、unknown、unverified 不要重试；用 op=verify 传原 records 与对应顺序的 recordIds 只读复核，无 ID 时先查询。新预览不会自动排除已有行。

#### 飞书自动化工作流（实验性）

在飞书中国站打开目标工作流并用 chrome_claim 占用标签页。chrome_feishu_workflow 只处理当前工作流，不执行或重跑。list 和 logs 只返回已渲染的条目；inspect 读取可见节点、条件和时间。diagnose 默认查可见的最近一次失败；可传 startTime（YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss）。找不到唯一记录时，先手动调整日志范围。

只允许调整明确已启用、没有草稿的每日定时。preview 传 time（HH:mm），展示前后时间并获得明确同意。60 秒内用原 tabId 和 previewId 调用 apply 一次。submitted 不是成功。等页面确认保存，确认没有未保存内容再刷新，用同一 previewId 调 verify。只有 verified 表示重新加载后匹配。超时或 unknown 时只核对，不重试。

### 飞书文档：读取、导出与实验性编辑

`chrome_feishu_read` 和 `chrome_feishu_export` 处理已 `chrome_claim` 的 `https://*.feishu.cn/docx/<token>` 和 `/wiki/<token>` 页面。实际对象必须渲染为飞书 docx 编辑器；云盘首页、目录页、表格、多维表格、幻灯片、登录页和其他对象会返回 `blocked` 或 `unknown`，不会继续猜页面结构。不依赖 `lark-cli`，也不读取登录凭据。

`chrome_feishu_read` 支持三种操作：`op="inspect"` 报告对象类型和可读能力；`op="blocks"` 分块返回带当前快照的 `blockRef`、Markdown 和纯文本的内容；`op="find"` 用 `heading`、`text`、`type` 检索全部候选，不替用户选择同名标题或重复段落。继续读取时，把上一次返回的 `nextCursor` 传给同一种操作和同一组筛选条件；游标绑定标签页、文档内容、操作和筛选条件，60 秒未使用、内容变化、导航、释放或登记/过期敏感输入保护后失效。

`chrome_feishu_export` 只支持 `op="markdown"`，导出当前标签页的一篇文档。宿主在 `~/.dsh/dsh-chrome-use/exports/feishu/export-*/` 写入 `document.md`、实际可保存的 `images/` 和 `manifest.json`；返回本地路径、块数、图片数和缺失列表，不把整篇正文重新塞回模型。图片只处理已渲染在文档中的 PNG、JPEG、GIF 和 WebP，限制单张 2 MB、总计 3.5 MB；来源限定为当前飞书来源或飞书 CDN 域名，跨源下载不携带 Cookie。未知块、隐藏块、预算耗尽、图片失败或跨源滚动覆盖不完整都会返回 `status="partial"` 和 `missing`，不会当作完整导出。

读取或导出可能短暂滚动虚拟列表再恢复位置，因此也需要遵守受保护站点确认和紧急暂停规则。读取和导出不修改正文。

**实验性编辑**仅限你授权的飞书中国站页面。先升级 Harness 插件和 Chrome 扩展。使用白名单时，须单独允许 `feishu_edit`，本地文件还需 `upload`，新建还需 `claim`。先占用目标标签页，再用 `chrome_feishu_edit` 预览：

- `create`：在 `/drive/home/` 传 `parent="personal"` 和 `title`。应用时，宿主只自动占用与个人库新增条目匹配的同租户新标签页。失败后先检查个人库，不要重建。
- `append`：在文末普通段落后追加。`insertAfter` 和 `replace` 分别在指定段后插入或替换单个普通段落，须传当前 `chrome_feishu_read` 返回的 `blockRef` 和原段完整文本 `expectedText`。编辑器必须可编辑，目标必须已渲染且能核实，选区不能跨段。

`markdown` 和 `path` 二选一。文件须为明确授权的绝对路径：UTF-8 的 `.md` 或 `.markdown` 最大 256 KB，`images` 最多 12 张 PNG/JPEG，单张最大 2 MB，合计最大 3.5 MB。每张图单独一行，按顺序从 `![说明](image:1)` 开始。用 `path` 时也可写与已授权同目录图片完全匹配的文件名，如 `![说明](图.png)`。工具不会自动读取正文里的路径。

核对预览并明确同意后，在预览生成后 60 秒内仅传 `op="apply"`、原 `tabId` 和 `previewId`，限用一次。只有保存信号和回读结果都能确认改动才算成功。遇到 `partial`、`unknown` 或超时，检查文档，不要重放。暂不支持删除、批注、评论、移动、附件下载、目录和子树操作。不要用 `chrome_fill`、`chrome_evaluate`、`chrome_cdp` 或 `lark-cli` 绕过限制。详见运行期技能 `feishu-docs`。

### 在一个标签页内执行计划

`chrome_batch` 默认按原顺序执行。传 `plan: true` 后，可以在执行时查找主文档内角色和名称完全匹配的唯一控件，并行验证结果。例如：

```json
{
  "tabId": 7,
  "plan": true,
  "steps": [
    { "action": "click", "when": { "selector": "#ready" }, "target": { "role": "button", "name": "保存" } },
    { "action": "assert", "checks": [{ "text": "已保存" }, { "selector": "#receipt" }] }
  ]
}
```

`when` 不匹配时只跳过当前步骤，结果标记 `skipped: true`，后面的断言仍会执行。`checks` 同时检查 1–4 个条件，不等待页面变化；需要等待时先加 `wait`。条件只能选 `text`、`selector`、`urlContains` 之一。`target` 代替 `click`、`fill` 或 `select` 的 `args.ref`，不选第一个相似项。白名单须允许对应动作、条件用的 `assert` 和定位用的 `find`。

最多 12 次逻辑操作，条件、定位、每条并行检查各算一次，底层安全复核不计。计划禁止 `predicate` 和 `stopOnNav: false`。旧扩展不支持计划时不会收到任何步骤。导航、对话框、部分填写或验证失败时检查停止位置和当前页面，**不要整批重试**。已发生的输入不会回滚。

需要更严格的限制时，在同一次计划调用中传 `"budget": {"operations": 8, "timeoutMs": 5000, "outputBytes": 8192, "noProgress": 3}`。各项可单独指定：

- 操作数（1–12）超限时整批不执行。时间（100–12000 毫秒）含扩展里的输入排队，不含宿主等待和取消后的清理。超时报 `PLAN_TIMEOUT`，输入可能已经发出。
- 结果按 UTF-8 字节计算（512–1048576），预留 128 字节给状态字段。放不下时停止后续步骤，返回 `output-budget`、已处理步数和省略数量，不返回部分正文。错误和协议外层不计入。
- 连续相同的断言、等待结果或相同条件跳过达到阈值（2–12）时，停止剩余步骤并返回 `no-progress`。不比较执行耗时，不推断重复按键的意图。不会跨调用累积。

**跳转后继续：**先检查上一批的结果，确认下一次点击尚未执行。等新页面加载完成后，在新计划里只传这一次点击，不要传原计划或旧 `ref`。例如：

```json
{
  "tabId": 7,
  "plan": true,
  "resume": {"origin": "https://example.org", "path": "/orders", "marker": "#order", "attribute": "data-order", "value": "42"},
  "steps": [{"action": "click", "target": {"role": "button", "name": "查看详情"}}]
}
```

来源和路径必须精确匹配，查询参数与片段不参与比较。业务编号取自唯一容器的 `data-*` 属性，不能只依赖网址。仅支持主文档内可见、中心无遮挡、纯文字的 `<button type="button">`。核验、查找、点击共计 3 次逻辑操作。隔离脚本在点击前同步复核，失败不改用鼠标。`verified` 表示目标通过核验并已调用 DOM 点击，不代表业务已成功；请单独验证结果。这不是跨请求去重，结果不确定时不要再次提交。

默认端口的 `port.json` 只由默认（DSH）bridge 写。同时运行多个 Harness 时，每个都用 `DSH_CHROME_USE_PORT` 指定一个自己的端口，并一直用同一个值；这样三份配对互不干扰，也不会因为启动顺序变化而失效。

多个 Harness 可以同时操作不同的标签页，同一个标签页仍只归一个 Harness。另一个 Harness 抢先占用时返回 `TAB_OWNED_BY_ANOTHER_HARNESS`，不会排队等待。原来的单 Harness 安装不需要改配置。

多个 Harness 之间还可以在后台互相留言：`chrome_send_message` 广播或按端口定向发送，`chrome_messages` 读取，对方会在下一次工具调用的结果里看到未读提示。这是异步留言板，不会打断正在执行的操作，也不会显示在扩展弹窗里。细节和限制见 [Harness 之间的留言板](docs/agent-messaging.md)。

### 6. Codex、OpenCode、Workbody 和其他 Harness

本包同时提供 DSH/Cordis 插件和独立 MCP 服务。使用 MCP 时，在客户端选择 stdio，将启动命令设为已安装的 `dsh-chrome-use-mcp`。如果同时运行 DSH 插件，请为 MCP 进程设置独立的 `DSH_CHROME_USE_PORT`（例如 `18793`），再用 `chrome_pair` 与扩展配对。

独立 MCP 只开放部分 `chrome_*` 工具。飞书文档仅支持 `chrome_feishu_read`，不提供编辑或导出。需要手工发送 JSON 命令时，请用[独立 JSON 运行器](docs/standalone-runner.md)，它不是 MCP 服务。

### 7. 跨机器连接（进阶可选项，只允许内网）

默认行为不变：扩展只连本机的 `127.0.0.1`。只有 Chrome 和 Harness 不在同一台机器上时（例如 Chrome 跑在局域网里另一台机器的远程桌面或容器里），才需要这一节。

Harness 侧要同时给端口和绑定地址，因为自动选端口只在 `127.0.0.1` 上探测：

```bash
DSH_CHROME_USE_PORT=18791 DSH_CHROME_USE_BIND_HOST=192.168.1.20 dsh web
```

扩展侧：打开扩展弹窗 → 「进阶：服务器地址」→ 填同一个内网 IP → 重新粘贴配对码连接。地址留空就是默认的 `127.0.0.1`。

**Harness 在 Docker 里时**，扩展连接的是宿主机，容器收到的 WebSocket 请求也带着宿主机地址。假设容器 IP 是 `172.16.22.2`，宿主机的内网 IP 是 `192.168.1.101`。把端口映射设为 `192.168.1.101:18791:18791`，并在容器里设置：

```env
DSH_CHROME_USE_PORT=18791
DSH_CHROME_USE_BIND_HOST=172.16.22.2
DSH_CHROME_USE_PUBLIC_HOST=192.168.1.101
```

重启 Harness，在扩展的“服务器地址”里只填 `192.168.1.101`，再粘贴配对码。配对码包含端口，所以宿主机和容器的端口必须相同。

`DSH_CHROME_USE_PUBLIC_HOST` 只给握手的 `Host` 白名单增加地址，不改变监听地址。多个地址用逗号分隔，可省略端口，例如 `192.168.1.101,[fd00::1]:18791`。不设置时仍按原规则检查。普通 HTTP 请求返回 404 只能说明端口可达；如果握手返回 403，先核对扩展填写的 IP 是否在白名单里。

限制：

- 只接受环回和内网地址：`127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`::1`、`fc00::/7`、`fe80::/10`。域名和公网 IP 会被拒绝，因为域名可以解析到任何地方，而这个设置决定页面内容发往哪里。
- 连接是明文 WebSocket：页面正文、截图和调试信息都会发到那台机器。只在信任的内网里用，不要把端口暴露到公网。
- 一个 Chrome 配置同时只填一个服务器地址；要连两台机器，用两个 Chrome 配置，或让其中一台走 SSH 隧道。

公网服务器更安全的做法是用 SSH 隧道，把远端的桥映射到本机回环，扩展地址保持 `127.0.0.1` 不变：

```bash
ssh -L 18791:127.0.0.1:18791 user@server
```

### 8. 维护者：冒烟测试与商店发布

- `npm run smoke`：用无头 Chrome 加载未打包的扩展，确认 service worker 正常注册。CI 的 `Real Chrome smoke` 任务跑同一段脚本。
- `npm run publish:store`：把 `dist/dsh-chrome-use-<version>.zip` 上传到 Chrome Web Store 并提交审核。需要环境变量 `CWS_CLIENT_ID`、`CWS_CLIENT_SECRET`、`CWS_REFRESH_TOKEN`、`CWS_APP_ID`；凭据只从环境读取，不会写进日志。工作流 `.github/workflows/publish-store.yml` 用 `chrome-web-store` 环境保存这些密钥，并要求 tag `release-v<version>` 指向 main 的同一个提交。
- 商店版本和 npm 版本共用 `package.json` 的 `version`；发布前先 `npm run package` 生成 zip，并在 `CHROMEWEBSTORE.md` 的版本表加一行。

---

# dsh-chrome-use

Let DeepSeek Harness read, operate and debug the Google Chrome on your machine.

MCP clients such as Codex and OpenCode can connect to the same Chrome extension through `dsh-chrome-use-mcp`. A separate JSON runner is available for manual testing.

### 9. 空闲标签页自动关闭（默认开启）

Agent 用 `chrome_open` 打开的标签页，在任务结束、连接断开后可能一直留着。现在默认会在空闲超时后自动关闭：

- 默认 30 分钟，弹窗里可以改成 1 秒到 600 分钟。
- 只处理 Agent 打开、已经不在调试、也没有被占用的标签页；你自己开的标签页、正在调试的、被 claim/lease 的、固定（pinned）的都不会被关。
- 连接断开（Harness 退出或崩溃）时，该连接打开过的标签页仍会立刻关闭，不用等超时。
- 弹窗的「关闭空闲标签页」下面会显示正在跟踪几个标签页、最早什么时候到期，便于确认清理确实在跑。
- 不想要就在弹窗里关掉「关闭空闲标签页」这个开关，设置会保存下来，清理由 `chrome_cleanup` 手动做。
- 自动关闭始终直接关，不弹网页的「离开此网站？」确认（清扫等不了人工点击）；手动 `chrome_close` 仍按「关闭时不再确认」的开关执行。

### 10. 后台操作和耗时

在弹窗里关掉「运行模式」的开关后，普通单击、原生下拉和滚动到元素直接在页面内执行，不再把 Chrome 窗口抬到最前。需要真实鼠标或键盘输入时，扩展仍会切换到目标标签页（只在该窗口内切换，不抢焦点）；窗口被最小化或完全遮挡时返回 `PAGE_HIDDEN`。需要双击、右键或浏览器用户手势时，可用 `mode="trusted"` 强制走真实鼠标事件。前台模式仍是默认行为；点击、填写等真实输入在前台模式下照旧抬窗口，原生下拉和滚动到元素不抬窗口。

- 相互独立的普通文本框，用 `chrome_fill_many` 的 `mode="independent"` 一次填写，最多 20 个。字段依赖前一个字段或需要富文本编辑时，用 `mode="ordered"`。返回按字段给出 `filled` / `unverified` / `unavailable`：只读或禁用的字段单独标记，其余字段照常写入。
- 密码、API 令牌、会话密钥这类不能写进对话记录的值，先用系统剪贴板复制好，再用 `chrome_paste` 填：扩展先全选目标字段再粘贴（失败时退回浏览器直接插入同一段文本），只回报字符数、输入方式和是否完成，绝不返回内容。剪贴板为空返回 `CLIPBOARD_EMPTY`，窗口被最小化或遮挡返回 `PAGE_HIDDEN`。
- `chrome_key` 的 `meta+v` / `ctrl+v`（以及 `c` 复制、`x` 剪切）会自动附带浏览器编辑命令，`chrome_paste` 需要元素 ref 时，canvas 等没有可定位元素的编辑器可以直接用 `chrome_key` 粘贴；也可以用 `command="paste"` 显式指定。
- `chrome_handoff` 把标签页交还给你操作（扫码、短信验证码、登录确认），默认等 300 秒、可设 10–600 秒，用户点页面上的「我做完了」后返回；需要新版扩展才支持完整长等待，旧扩展仍按原超时。
- 用 `chrome_click` 的 `expect.response` 或 `expect.change` 点一次并验证结果；等待只接受点击之后发出的请求，页面自己的轮询不会误命中。验证超时后先检查页面状态，以免重复提交。
- 对大页面使用 `region` 或 `includeFrames=false` 缩小快照范围。翻页时一并传入返回的 `snapshotId` 和 `nextOffset` 对应的 `offset`。
- 调用 `chrome_performance` 查看当前会话最近 200 次浏览器调用。任务开始前传 `reset=true` 清零。报告包含工具往返耗时的 p50 和 p95、排队时间、页面等待时间及切换标签次数。这个工具只服务排障，不是面向用户的功能，正常任务不需要调用。

## Install

> **Install the Harness plugin first, then the Chrome extension, then pair them.** The plugin can be installed in three ways; pick one and copy the command.

### 1. Install the Harness plugin

Pick any of the three ways below; the commands are ready to copy.

**Let your agent do it (recommended)**: send this sentence to the agent you are using:

```text
Please install the DSH plugin dsh-chrome-use from https://github.com/tao1020/dsh-chrome-use
```

**GitHub repository (always the latest)**

```sh
dsh plugin --profile desktop add github:tao1020/dsh-chrome-use
```

**npm**

```sh
dsh plugin --profile desktop add dsh-chrome-use
```

> npm mirrors (npmmirror, for example) may lag behind the official registry; if you end up with an older version, use the GitHub method above.

> `desktop` in the command is the default profile of the desktop app; if you use another profile, replace it with its name (for example `web`). The desktop app can also install plugins from Settings → Plugins, without a command line.

### 2. Install the Chrome extension

The extension lives in the Chrome Web Store. Open the link below and click "Add to Chrome":

**https://chromewebstore.google.com/detail/anobmlnjdeahldefeikjdmmnckphpdhc**

Then check it once: open `chrome://extensions`, find dsh-chrome-use, and make sure **the card has no red "Errors" button** and that its **version matches the one at the bottom of the popup**. If the background script does not start, the popup now says so when you click "Connect"; disable and re-enable the extension as it tells you.

### 3. Pair

In the Harness settings → dsh-chrome-use, click "Generate pairing code"; open the dsh-chrome-use extension from the Chrome toolbar, paste the 8-character code (it may contain letters and already carries the port, so you do not fill the port in), and click "Connect". You can also just say in the chat: "please connect the browser with chrome_pair."

Requires Google Chrome 120 or newer and DeepSeek Harness 0.2.1-rc.2 or newer (0.4.0-alpha.1 is supported). Development and tests use Node.js 22 or 24.

After a successful pairing, restarting the Harness, restarting Chrome, or an extension auto-update reconnects automatically. "Disconnect all" stops automatic reconnecting; next time leave the pairing code empty and click "Connect". Clearing the pairing data requires pairing again.

You can also open `dsh-chrome-use` in the official plugin manager and use its Settings tab to check the connection, generate a pairing code, and check for updates. It uses the same settings panel and connection state as Settings → dsh-chrome-use in the bottom-left avatar menu, so there is no second configuration.

**Connecting lets the Harness operate every normal web page in this Chrome, including sites you are logged in to.** Page content, screenshots and debugging information may be sent to the model service configured in your Harness. See [Privacy](PRIVACY.md).

### 4. @ a tab in the conversation

Type `@` in the composer and a "Chrome 标签页" group lists every http/https page open in Chrome, with its title and URL. Picking one inserts a tab reference, so the message carries that page's tabId, title and URL instead of making the model guess between dozens of tabs. The reference sits on its own line, separated from your own words by a `---` rule, so the transcript stays short: one `[Chrome 标签页 #123] 《title》 url` line and a divider, not a paragraph of instructions.

The picked tab still needs `chrome_claim` before any operation, because a tab belongs to one chat at a time. That rule, and what to do on TAB_NOT_OWNED, lives in the runtime skill and the tool descriptions instead of your message. When the extension is not connected the group shows a single hint row and leaves the other `@` candidates alone.

You can also right-click a tab and choose "复制 DSH Chrome Use 引用" instead of opening the `@` menu. The extension writes the same reference (`[Chrome 标签页 #123] 《title》 url` plus a divider) to the system clipboard; what the model receives after pasting is the same as picking that tab with `@`. Copying does not require pairing and does not claim the tab, but the Harness still needs a connected extension and must `chrome_claim` before operating on the page.

### 5. Several harnesses at once (optional)

When `DSH_CHROME_USE_PORT` is not set, the plugin uses one fixed port: the first start remembers the port in `~/.dsh/dsh-chrome-use/port.json` (18791 when there is no record) and every later start uses that same port. If the port is busy the plugin retries for five seconds (giving a previous process time to exit) and then reports `BRIDGE_START_FAILED` instead of moving to a neighbour such as 18793.

A fixed port is what keeps a pairing valid: the extension stores its pairing token per port, so a port that moves on its own invalidates a pairing the user already made. To change the port, set `DSH_CHROME_USE_PORT` explicitly (that port is then used strictly and a busy one still fails instead of switching) and pair again with a new code; scripts and tests should set it explicitly.

```sh
DSH_CHROME_USE_PORT=18793 DSH_CHROME_USE_NAME=Codex dsh
```

`DSH_CHROME_USE_NAME` is an optional display name: the extension popup then shows that port as "Codex · 18793", which makes harnesses easy to tell apart; without it, only the port is shown. The name is display-only, plays no part in routing, and is not shared with other harnesses.

When the desktop app is started from the GUI it may not see shell environment variables. Set them the way the desktop app expects, or start it from a terminal.

To pair a second Harness, paste its new `pairingCode` into the extension popup; the code already carries the actual port. The extension stores a separate token for each port, up to 10 of them; a Harness keeps its port, so the token keeps working and only an explicit port change or a new pairing needs a fresh code. The old numeric compatibility code still only works on port 18791.

Port 18792 is reserved for the `scripts/fixture.mjs` test page; the fixed port never uses it and `DSH_CHROME_USE_PORT=18792` is rejected.

`chrome_snapshot` and `chrome_find` can display longer lists as a JSON table. `columns` names the cells, `common` applies to every row, and `rows` preserves order and duplicates. A null cell means absent; the trailing `attributes` object appears only when needed.

Copy a `ref` directly. When a snapshot shares `refPrefix` across at least eight handles, concatenate that table's prefix and the row's `refSuffix` without spaces before acting or applying deltas. Never substitute a row number. A null suffix means no target. `chrome_find`, delta inserts and persisted results keep full handles. Set `DSH_CHROME_USE_AX_RENDER=json` before starting the host for the original text format.

Opt in with `baselineId: "new"` on `chrome_snapshot`. Pass the latest returned ID with the same scope only while you have its rows. Replace rows on `elements`; for `delta`, verify `from`, expand table rows to objects, apply each `rows.splice(at, remove, ...insert)` in order and verify `count`. Replace all metadata. Restart with `"new"` after a lost reply or mismatch. One baseline per tab lasts up to 60 seconds. Older workers, incomplete or oversized reads may only return full results. Changes cover the returned window, not the entire page. Use `snapshotId` alone for pagination.

`chrome_batch` with `plan: true` runs on one document. `when` skips only its step on a miss. `target: {role, name}` replaces `args.ref` for click, fill or select and requires one exact main-frame match. For an assert step use `checks` instead of args to run 1–4 immediate checks in parallel, each with one of `text`, `selector`, `urlContains`. Use a separate wait for delayed changes. Each condition, lookup and parallel check counts toward the 12-operation limit. Allow implicit assert/find in restricted deployments. No predicates, navigation continuation or legacy downgrade. Inspect skipped steps, partial input and verification failures; never replay an uncertain batch. There is no rollback.

Only the default (DSH) bridge writes the default port's `port.json`. When several harnesses run at once, give each one its own `DSH_CHROME_USE_PORT` and keep that value: the pairings then stay independent and cannot be invalidated by startup order.

Prefer content and snapshots for text and controls. For layout checks, use `chrome_screenshot` with `preview:true` and optionally a visible main-document ref or unique selector. It captures a PNG without scrolling (up to 1280 pixels per edge and 720,000 pixels total). `pageRect` uses document CSS coordinates, not input coordinates. `partial` flags clipping; sampled visibility checks cannot exclude all overlays. Omit preview for full detail, full-page or JPEG capture. Only use `inline:true` if sending the image to the model is appropriate.

For a frozen `chrome_content` read, pass `contentId: "new"` and optionally a selector. For a table, select one HTML table and set `format: "table"`. Continue with only `tabId`, returned `contentId`, `offset: nextOffset` and optional `maxChars`. Concatenate without separators before parsing JSON. Only loaded DOM rows are included; spans are not expanded. On expiry discard all chunks and restart. Limit: one million UTF-16 units per extraction, 60 seconds, one per tab. Older extensions support only ordinary reads.

#### Canvas clicks and Feishu Base

Use chrome_click with ref or viewport CSS x/y, never both. Coordinate clicks use trusted input. For chrome_feishu_bitable configure DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN securely on the host, claim a China Base/wiki tab with table in its URL and use read or locate (recordId + field, not a visual click). Preview up to 100 scalar records, obtain explicit approval, then apply the previewId once within 60 seconds. Only verified means readback matched. Never replay uncertain writes; verify with records and recordIds. This is not browser-session authorization.

Use `fields` for formula and relation metadata. A `read` filter targets the underlying table, not the current view. Supply distinct `recordIds` in row order for `preview` updates; omitting IDs appends. A pre-write comparison cannot eliminate external races.

`chrome_feishu_workflow` (experimental, Harness only) lists mounted workflows, inspects visible nodes and diagnoses visible failed runs. For a clean, enabled daily timer, preview `time` (HH:mm), obtain approval and apply once. After save confirmation, reload when safe and verify with the same preview ID within 60 seconds. No workflow execution.

Use `chrome_wait` with `readySelector` for an unobstructed stable target or `layers: true` for overlay hints. `chrome_fill` defaults to background native text input on unfocused pages when eligible. Focused pages, ordered forms and fill-before-key chains retain real input. Background fills do not focus a field; request foreground mode up front if trusted events or subsequent keystrokes are needed. Never retry an uncertain write.

#### Feishu documents: reading, export and experimental editing

`chrome_feishu_read` and `chrome_feishu_export` work on claimed `https://*.feishu.cn/docx/<token>` and `/wiki/<token>` tabs that actually render a Feishu docx editor. Cloud home, directories, sheets, base, slides, login and other objects return `blocked` or `unknown`. No `lark-cli` is used and login credentials are not read.

`chrome_feishu_read` supports `op="inspect"`, `op="blocks"` and `op="find"`. Blocks keep source order and snapshot-specific `blockRef` values; find returns every matching candidate and uses `heading`, `text` and `type` as filters. Continue with the same op and filters plus `nextCursor`; the cursor is bound to the tab, document content and query, and expires after 60 seconds without use, navigation, release, a content change, or a change/expiry of remembered-input protection.

`chrome_feishu_export` supports only `op="markdown"`. The host writes `document.md`, available `images/` and `manifest.json` in a fresh `~/.dsh/dsh-chrome-use/exports/feishu/export-*/` directory and returns local paths, counts and a missing list instead of the document body. Only rendered PNG, JPEG, GIF and WebP images from the current Feishu origin or Feishu CDN domains are fetched, with no cross-origin cookies. Limits are 2 MB per image and 3.5 MB total. Unknown or hidden blocks, exhausted budgets, missing images or incomplete virtual-scroll coverage return `status="partial"` with `missing` entries. Reads and exports can briefly scroll a virtualized document and restore its position, so protected-site confirmation and the emergency pause apply.

**Experimental editing** is limited to authorized Feishu China pages. Upgrade both the Harness plugin and the Chrome extension. If using an allowlist, enable `feishu_edit` separately, plus `upload` for local files and `claim` for creation. Claim the tab and preview with `chrome_feishu_edit`:

- For `create`, start at `/drive/home/` with `parent="personal"` and `title`. On apply, the host automatically claims the new tab only if it belongs to the same tenant and matches the new personal library entry. Check the library on failure. Do not create again.
- Use `append` after the final ordinary paragraph. For `insertAfter` or `replace`, pass the current `blockRef` from `chrome_feishu_read` and the paragraph's entire original text as `expectedText`. Replace only one ordinary paragraph. The editor must allow edits and the target must be rendered and verifiable. Selections cannot span paragraphs.

Supply either `markdown` or `path`. Use only explicitly authorized absolute file paths: a UTF-8 `.md` or `.markdown` file up to 256 KB and up to 12 PNG/JPEG files in `images` (2 MB each, 3.5 MB total). Reference each image on its own line in order, starting with `![alt](image:1)`. With `path`, an exact filename such as `![alt](plot.png)` also works for an authorized image in the same directory. The tool never opens paths automatically from Markdown.

After explicit approval, apply once within 60 seconds of preview using only `op="apply"`, the original `tabId` and `previewId`. Success requires both a save signal and matching readback. On `partial`, `unknown` or timeout, inspect the document without replaying the edit. Deletion, comments, annotations, moves, attachment downloads, folder and subtree operations remain unsupported. Do not bypass restrictions with `chrome_fill`, `chrome_evaluate`, `chrome_cdp` or `lark-cli`.

By default, use `chrome_help({})` to list actions, `chrome_help({name:"snapshot"})` for one schema and `chrome_call({name:"snapshot",args:{tabId:123}})` to run it. The SDK stays fixed. Set `DSH_CHROME_USE_TOOL_MODE=static` for all original tools (also the default on older hosts without scoped lookup, guards or registry inclusion), or `tiered` for the previous per-Agent `chrome_load_tools` workflow. Outer approvals and logs see `chrome_call`; use static mode for per-tool approval rules.

To narrow the surface, set `DSH_CHROME_USE_ALLOWED_ACTIONS` to a comma-separated list of short tool names, for example `DSH_CHROME_USE_ALLOWED_ACTIONS=snapshot,tabs,click`. Tools outside the list fail with `ACTION_NOT_ALLOWED` (fail-closed: a typo disables the tool); the diagnostics `chrome_setup`, `chrome_status`, `chrome_pair`, `chrome_doctor` and `chrome_report` always stay available. Unset means every tool is available. `chrome_status` and `chrome_doctor` report the effective list.

Several harnesses can work on different tabs at the same time; a tab still belongs to only one harness. When another harness got there first you get `TAB_OWNED_BY_ANOTHER_HARNESS`, and there is no queueing. Existing single-harness setups need no configuration change.

Harnesses can also leave each other messages in the background: `chrome_send_message` broadcasts or targets a specific port, `chrome_messages` reads them, and the receiver sees an unread hint in the result of its next tool call. This is an asynchronous message board: it does not interrupt a running operation and is not shown in the extension popup. Details and limits: [Messages between harnesses](docs/agent-messaging.md).

### 6. Codex, OpenCode, Workbody and other harnesses

This package includes both a DSH/Cordis plugin and a standalone MCP server. Configure your MCP client to launch the installed `dsh-chrome-use-mcp` command over stdio. If the DSH plugin is also running, give the MCP process its own `DSH_CHROME_USE_PORT` (for example, `18793`), then use `chrome_pair` to pair it with the extension.

The standalone MCP server exposes a subset of the `chrome_*` tools. For Feishu documents it offers only `chrome_feishu_read`, not editing or export. For manual JSON commands, use the [standalone JSON runner](docs/standalone-runner.md), which is not an MCP server.

### 7. Connecting across machines (optional, private networks only)

The default does not change: the extension dials `127.0.0.1`. This section is only for the case where Chrome and the Harness run on different machines, for example Chrome inside a remote desktop or container on the LAN.

The Harness side needs an explicit port as well as the bind address, because automatic port selection only probes `127.0.0.1`:

```bash
DSH_CHROME_USE_PORT=18791 DSH_CHROME_USE_BIND_HOST=192.168.1.20 dsh web
```

In the extension: open the popup, expand "进阶：服务器地址" (advanced: server address), fill in the same private IP, paste the pairing code again and connect. Leave it empty for the `127.0.0.1` default.

**Harness in Docker:** Docker forwards the connection but preserves the host address in the WebSocket `Host` header. For a container at `172.16.22.2` on a LAN host at `192.168.1.101`, publish `192.168.1.101:18791:18791` and set these variables in the container:

```env
DSH_CHROME_USE_PORT=18791
DSH_CHROME_USE_BIND_HOST=172.16.22.2
DSH_CHROME_USE_PUBLIC_HOST=192.168.1.101
```

Restart the Harness, enter just `192.168.1.101` in the extension and paste the pairing code. The host and container ports must match because the code carries the port.

`DSH_CHROME_USE_PUBLIC_HOST` adds exact addresses to the handshake allowlist without changing the listener. Separate addresses with commas; the port is optional, e.g. `192.168.1.101,[fd00::1]:18791`. Leave it unset for the original checks. An HTTP 404 only confirms reachability. If the upgrade returns 403, check that the extension's IP is on the list.

Limits:

- Only loopback and private addresses are accepted: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`. Hostnames and public IPs are refused, because a hostname can resolve anywhere and this setting decides where page content travels.
- The connection is plain WebSocket, so page text, screenshots and debug information go to that machine in clear text. Use it only on a network you trust, and never expose the port to the internet.
- One Chrome profile holds one server address. To reach two machines, use two profiles, or keep one of them behind an SSH tunnel.

For a server on the public internet, prefer an SSH tunnel that maps the remote bridge onto your own loopback and leave the extension address at `127.0.0.1`:

```bash
ssh -L 18791:127.0.0.1:18791 user@server
```

### 8. Maintainers: smoke test and store release

- `npm run smoke` loads the unpacked extension in headless Chrome and checks that its service worker registers; the `Real Chrome smoke` CI job runs the same script.
- `npm run publish:store` uploads `dist/dsh-chrome-use-<version>.zip` to the Chrome Web Store and submits it for review. It reads `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN` and `CWS_APP_ID` from the environment only. `.github/workflows/publish-store.yml` keeps those secrets in the `chrome-web-store` environment and requires the `release-v<version>` tag to point at main.
- The store build and the npm package share `package.json`'s `version`; run `npm run package` before publishing and add the matching row to the version table in `CHROMEWEBSTORE.md`.

### 9. Idle tabs close automatically (on by default)

Tabs an agent opened with `chrome_open` used to outlive the task and pile up. They are now closed once idle:

- 30 minutes by default; the popup accepts anything from 1 second to 600 minutes.
- Only tabs this extension opened, with no debugger attached and no lease, are closed. Your own tabs, tabs under the debugger, claimed/leased tabs and pinned tabs are never closed.
- When a connection drops (Harness exits or crashes), the tabs that connection opened are still closed immediately rather than waiting for the timeout.
- The popup shows how many tabs are tracked and when the oldest one is due, so cleanup is visible.
- Turn the "close idle tabs" switch off in the popup to keep tabs instead; that choice is stored, and `chrome_cleanup` remains available for manual cleanup.
- The sweep always closes without the page's "Leave site?" prompt (nobody is there to answer it); manual `chrome_close` still follows the "close without confirming" setting.

### 10. Background actions and timings

Turn the run-mode switch off in the popup and ordinary clicks, native select controls, and scroll-to-element run inside the page without raising the Chrome window. Real mouse or keyboard input still switches the target tab within that window; a minimized or fully covered window returns `PAGE_HIDDEN`. `mode="trusted"` forces real mouse events even in background mode. Foreground mode stays the default: real input still raises the window, while native selects and scroll-to-element never do.

- Use `chrome_fill_many` with `mode="independent"` for up to 20 independent native text fields; `mode="ordered"` for linked fields or rich-text editors. Each field reports `filled`, `unverified`, or `unavailable`; one read-only field no longer abandons the rest of the batch.
- For a value that must never appear in the transcript (password, API token, session key), copy it first and fill it with `chrome_paste`: the extension selects the field's content and pastes from the system clipboard, falling back to browser insertion of the same text, and returns only the character count, the input mode and the completion flag — never the value. An empty clipboard fails with `CLIPBOARD_EMPTY`; a minimized or covered window fails with `PAGE_HIDDEN`.
- Use `expect.response` or `expect.change` to click and verify in one call. The waiter only accepts requests started after the click, so a page's own polling cannot satisfy it. Inspect the page after an expectation times out instead of clicking again.
- Narrow large snapshots with `region` or `includeFrames=false`; continue with the returned `snapshotId` and pass `nextOffset` as `offset`.
- `chrome_performance` summarizes the most recent 200 browser calls for the current chat; pass `reset=true` before a task to start a new measurement. It exists for troubleshooting only, not as a user feature, and normal tasks do not need it.
