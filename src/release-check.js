const RELEASE_TEXT_ZH = {
  updateBadVersion: '无法识别版本号',
  updateNoRelease: '暂时没有正式发布的版本。',
  updateHttpFailed: '检查失败（HTTP {status}），请稍后重试或查看发布页面。',
  updateTooLarge: '版本信息过大，请查看发布页面。',
  updateNoStable: '未找到稳定版本',
  updateFound: '发现新版本 {version}',
  updateLatest: '当前已是最新版本（{current}）',
  updateTimeout: '检查更新超时，请重试。',
};
function releaseText(key, params = {}) {
  const template = RELEASE_TEXT_ZH[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}
export function newerVersion(latest, current, t = releaseText) {
  const parse = value => /^\d+\.\d+\.\d+$/.test(value) ? value.split('.').map(Number) : null;
  const a = parse(latest), b = parse(current);
  if (!a || !b) throw new Error(t('updateBadVersion'));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
export async function checkRelease(current, fetcher = fetch, t = releaseText) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetcher('https://api.github.com/repos/tao1020/dsh-chrome-use/releases/latest', { signal: controller.signal, credentials: 'omit', redirect: 'error', headers: { Accept: 'application/vnd.github+json' } });
    if (response.status === 404) return { message: t('updateNoRelease') };
    if (!response.ok) throw new Error(t('updateHttpFailed', { status: response.status }));
    const text = await response.text();
    if (text.length > 262144) throw new Error(t('updateTooLarge'));
    let release;
    try { release = JSON.parse(text); }
    catch (cause) { throw new Error(t('updateBadVersion'), { cause }); }
    if (typeof release?.tag_name !== 'string') throw new Error(t('updateBadVersion'));
    const version = release.tag_name.replace(/^release-v/, '');
    if (release.draft || release.prerelease) throw new Error(t('updateNoStable'));
    return { message: newerVersion(version, current, t) ? t('updateFound', { version }) : t('updateLatest', { current }), version };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(t('updateTimeout'));
    throw error;
  } finally { clearTimeout(timer); }
}
