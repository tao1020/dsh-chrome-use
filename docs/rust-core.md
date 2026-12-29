# 启用和验证 Rust 加速

**执行命令前，先分清只读检查和会写文件的构建。** 扩展自带 WebAssembly 模块，宿主默认使用 JavaScript，可选用本机编译的 Node-API 模块。启用加速不需要卸载扩展，卸载可能丢失配对信息。

## 确认是否启用

在 DSH 里运行 `chrome_status`，检查三项：

- `connected: true`：浏览器已连接。
- `hostCore: rust-napi-v1`：宿主加载了本机编译的 Node-API 模块。
- `features` 包含 `rust-wasm-v1`：Chrome 扩展已加载包内的 WebAssembly 模块。

宿主与扩展可以独立回退。`js-not-built` 表示没有本机模块，`js-load-failed` 表示加载失败或接口不匹配，`js-disabled` 表示主动停用。扩展未报告 Rust 标记时走 JavaScript。检查时不要把版本号相同或 `missingCapabilities` 为空当成 Rust 启用的证据。

## 哪些操作会变快

宿主用 Rust 逐行比较非隔行的 8 位 RGB/RGBA 截图、对比大段 DOM、提取文字断言所需的正文，以及生成 CSV 和 XLSX。图片对比和表格文件编码交给后台线程，最多同时运行 2 个任务，另有 32 个等待位。取消后不再使用结果，已经开始的计算会占用原来的位置，直到结束。PNG 和 XLSX 的压缩字节可能不同，验收比较解码后的像素、统计值和解压后的工作表内容。

扩展用 Rust 匹配操作前后的元素，处理长文本中密集出现的敏感词。它只编译扩展目录中的 `core.wasm`，不下载远程代码，不向网页暴露模块。初始化限时 1.5 秒，单次工作区上限为 8 MiB，处理敏感文本后立即清零，超过 256 KiB 的调用结束后丢弃实例。

Chrome API、页面操作、权限、配对和重试仍由 JavaScript 控制。快照按列缓存，身份判断保留完整名称。Base64 校验、快照渲染、飞书分页和 MCP 分片读取保留在 JavaScript 中，避免来回复制字符串。短文本、稀疏命中和其他合法 PNG 布局仍走兼容路径。Rust 已拒绝的损坏图片不会换解码器重试。任何路径都不会为了加速重放点击或提交。

## 只读检查与本地基准

在源码仓库根目录运行。以下命令不会安装、更新或发布插件。宿主对照需要先构建原生模块。`--check` 只比较两套实现的实际输出；完整对照先验证输出，再预热 10 次、采样 100 批，报告单次耗时的 P50、P95 和 P99。宿主还报告每次调用消耗的 CPU 时间和测试进程的峰值常驻内存。峰值包含样本和预热，不能当作 Chrome 的总内存。

宿主对照默认比较同一版本的 JavaScript 和 Rust 路径。要与改动前的代码比较，将 `DSH_BENCH_BASE` 指向可信、已安装依赖的 0.34.0 源码目录。合成数据不包含网络、浏览器渲染和翻页等待，不能代表整套插件的提速倍数。多标签测试另做 1000 次快照，检查保留的行数和释放后的堆占用。

```sh
npm run check
node scripts/bench-core.mjs --check
node scripts/bench-core.mjs
node scripts/bench-mask.mjs
node --expose-gc scripts/bench-retention.mjs
```

## 本地构建与启用

宿主构建需要 Node.js 22 或更新版本、Rust 和 Cargo。两份 Cargo 锁文件固定依赖版本。安装 npm 包不会自动下载原生库或启动 Cargo。重建扩展模块还需要 `wasm32-unknown-unknown` 目标。CI 用 `nightly-2025-02-28` 重建并逐字节核对包内模块。

以下命令只在当前包的 `native/bin` 目录中构建或替换当前平台的原生库。先保留上一次验证过的产物，以便恢复。只使用宿主加速时，不需要重建扩展模块。

```sh
node scripts/build-rust.mjs native
```

先结束进行中的浏览器任务。重载会断开连接，自动化打开的标签页可能关闭。让 DSH 重新加载已链接的插件，在 `chrome://extensions` 里只重载原来的 dsh-chrome-use 卡片，然后核对状态。替换已加载的同名原生库后，如果进程仍持有旧模块，保存工作并完全退出再打开 DSH。不要为了刷新而清空配对数据。

## 回退与排查

要仅停用宿主加速，在启动宿主前设置 `DSH_CHROME_USE_DISABLE_RUST=1`。测试时设置 `DSH_CHROME_USE_REQUIRE_RUST=1` 可以让缺失或不兼容的原生模块直接报错。不要同时设置两个开关。这两个变量不改变 Chrome 扩展。

要恢复旧版，先停止自动化，确认目录里没有需要保留的新编辑，再恢复原来的源码、扩展及相应产物，按上面的步骤重新加载两端。旧版可能没有 `hostCore` 字段。重新获取快照后再操作，不复用重载前的元素引用。
