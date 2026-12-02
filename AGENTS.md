# 仓库约定（Agent 必读）

面向在本仓库里干活的人（含 Agent）。发布流程相关的经验都写在这里，改发布脚本前先读完。

## 发布到 Chrome 应用商店

### 三条边界，先记住

1. **发布由人工触发，`publish-store.yml` 只接受 `workflow_dispatch`。** 打 tag `release-v<version>` 之后由人在 Actions 点运行，脚本不会自己发布。
2. **`publish-store.mjs` 会真的把包提交给谷歌审核。** 本地不要随手跑；需要验证只跑 `npm run check:store`（只读）。
3. **登录凭据只从环境变量读**（`CWS_CLIENT_ID`、`CWS_CLIENT_SECRET`、`CWS_REFRESH_TOKEN`、`CWS_APP_ID`），不落盘、不打日志。本机调试用的 `~/.config/dsh-cws/` 不得写进仓库。

### 提交前先查状态

```bash
npm run check:store
```

它读两处：npm 的 `latest`，和 Chrome 更新服务器实际下发的 crx 文件名（`..._0_20_0_0.crx` 里的 `0_20_0_0` 就是线上版本）。只读，不改任何东西。落后的版本数超过 `DSH_CHROME_USE_STORE_MAX_LAG`（默认 1）就以非零退出。

走代理时用 `HTTPS_PROXY=http://127.0.0.1:10808 npm run check:store`；Node 原生 `fetch` 不读代理环境变量，脚本用 `undici` 的 `ProxyAgent` 兜住（`undici` 在 devDependencies 里，别删）。`undici` 缺失时脚本会在 stderr 明说「忽略了代理」，不会假装是因为 Google 连不上。

完全连不上 Google 的机器用 `npm run check:store -- --local`：只打印本地版本，不发任何请求，永远不会失败。

### 最常见的失败：隐私做法没填

上传成功、`publish` 返回 400：

```
Publish condition not met: To publish your item, you must provide mandatory privacy
information in the new Developer Dashboard ... enter this information on the Privacy practices tab
```

**这个错误只能人工修**，API 补不了，别再尝试从代码里绕：

- Chrome Web Store 只开放了 `chromewebstore` 和 `chromewebstore.readonly` 两个 OAuth scope；
- 上传发布用的 v1.1 API 只有 `insert` / `update` / `publish` / `get` 四个方法，`Item` 资源里没有隐私字段；
- 新版 v2 API 虽然定义了 `fetchStatus` / `cancelSubmission`，但用我们这种上传凭据访问一律 403（连不存在的 ID 也是 403，说明是没授权，不是没找到）。

人工步骤：打开 https://chrome.google.com/webstore/devconsole ，从主页选这个扩展，进「Privacy practices」标签，把必填项补齐（单一用途说明、权限理由、数据使用声明、隐私政策 URL），保存后重新点发布。

脚本遇到这个错误时会打印后台链接和「需要人工填写隐私做法」，看到就直接按提示人工处理，不要重试，重试一定会再失败。

### 撤销审核也做不到

如果包已经提交在审，想用新包替换，只能人工在后台点撤销再传。API 没有对外暴露这条路（原因同上）。

要判断当前有没有在审的提交，看两点是否不一致：

- v1.1 `GET /chromewebstore/v1.1/items/<id>?projection=DRAFT` 返回的 `crxVersion`（后台躺着的版本）；
- 更新服务器下发的 crx 文件名里的版本（线上正在发的版本）。

两者不同 = 有包在审或已批未发；相同 = 线上就是它。

### 一次成功的发布是什么样

1. 合到 `main`，`npm run check` 和 `npm test` 都过；
2. 打 tag `release-v<version>`（指向 main 的同一个提交），推上去；
3. Actions 里手动跑 `Publish Chrome Web Store build`；
4. 日志出现 `publish-store: submitted for review`；
5. 之后再跑 `npm run check:store`，线上版本落后 <= 1 视为正常在审。

推 tag 还会触发 `Old Chrome smoke`，用 Chrome for Testing 120 加载扩展。它守的是 `minimum_chrome_version` 这条底线：0.19.0 就是用了 148 才有的枚举值，在老版本上后台脚本直接崩溃，而成天用新版 Chrome 的冒烟测试永远看不见。这个 job 固定 `ubuntu-22.04`（库名和 user-namespace 限制都对得上 120 的构建环境），品牌 Google Chrome 从 137 起忽略 `--load-extension`（Chromium 和 Chrome for Testing 仍然认），脚本按版本统一切到 DevTools 的 `Extensions` 域是为了不依赖这个差异；升级 `OLD_CHROME_VERSION` 时不用改代码，但改了就要重新确认冒烟能跑通。

审核最多 14 个工作日。期间不必反复提交，每次重提都要重新排队。

## 发布到 npm

见 `docs/npm-publishing.md`，从 tag 跑 `Publish npm package` workflow，不要在本地 `npm publish`。

## 版本号

`package.json`、`extension/manifest.json`、`src/client.js` 三处必须一致，`npm run check` 会校验。改版本用 `npm version` 或手动同步三处，别只改一个。

## 测试

改发布脚本必须补测试，`test/store-version.test.js` 是现成的例子。测试里的网络请求一律打本地桩或指向必然失败的地址，不要在单元测试里真的访问 Google。
