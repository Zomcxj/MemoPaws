const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE_URL = process.env.MEMOPAWS_E2E_BASE_URL || 'http://127.0.0.1:1430';
const MOCK_SCRIPT = fs.readFileSync(path.join(__dirname, 'mock-tauri.js'), 'utf8');

async function openTrayPanel(browser) {
  const context = await browser.newContext({ viewport: { width: 380, height: 520 } });
  await context.addInitScript(MOCK_SCRIPT);
  const page = await context.newPage();
  await page.goto(`${BASE_URL}/#tray-panel`, { waitUntil: 'networkidle' });
  await page.locator('.tray-panel').waitFor();
  return { context, page };
}

async function openMemoInTray(page) {
  await page.getByRole('tab', { name: 'Markdown' }).click();
  await page.locator('.tray-memo-row', { hasText: 'Test Memo' }).click();
  await page.locator('.tray-memo-textarea').waitFor();
}

async function staleTraySaveKeepsDraft(browser) {
  const { context, page } = await openTrayPanel(browser);
  try {
    await openMemoInTray(page);
    const input = page.locator('.tray-memo-textarea');
    await input.fill('Tray draft');
    // Commit another window's edit just before this window's write reaches storage.
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'memo_update' && args.memo.content === 'Tray draft') {
          const memo = await invoke('memo_get', { id: 1 });
          await invoke('memo_update', { memo: { ...memo, content: 'Other window saved first' } });
        }
        return invoke(command, args);
      };
    });
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.locator('.tray-editor-actions .tray-accent-btn:not(:disabled)').waitFor();
    const memo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('memo_get', { id: 1 }));
    assert.equal(memo.content, 'Other window saved first', 'a stale tray save must not overwrite the newer note');
    await page.locator('.tray-banner', { hasText: '其他窗口' }).waitFor();
    assert.equal(await input.inputValue(), 'Tray draft');
    await page.getByRole('button', { name: '重新加载', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.tray-memo-textarea').value === 'Other window saved first');
  } finally {
    await context.close();
  }
}

async function editsDuringSaveStayDirty(browser) {
  const { context, page } = await openTrayPanel(browser);
  try {
    await openMemoInTray(page);
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args) => command === 'memo_update'
        ? new Promise((resolve, reject) => {
            window.__RELEASE_TRAY_SAVE__ = () => invoke(command, args).then(resolve, reject);
          })
        : invoke(command, args);
    });
    await page.locator('.tray-memo-textarea').fill('First edit');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => typeof window.__RELEASE_TRAY_SAVE__ === 'function');
    await page.locator('.tray-title-input').fill('Title typed while saving');
    await page.locator('.tray-memo-textarea').fill('Text typed while saving');
    await page.evaluate(() => window.__RELEASE_TRAY_SAVE__());
    await page.locator('.tray-editor-actions .tray-accent-btn:not(:disabled)').waitFor();
    assert.equal(await page.locator('.tray-title-input').inputValue(), 'Title typed while saving');
    assert.equal(await page.locator('.tray-memo-textarea').inputValue(), 'Text typed while saving');
    await page.getByRole('button', { name: /返回/ }).click();
    await page.locator('.tray-confirm').waitFor();
  } finally {
    await context.close();
  }
}

async function settingsReachAnOpenTrayPanel(browser) {
  const { context, page } = await openTrayPanel(browser);
  try {
    await page.emulateMedia({ colorScheme: 'dark' });
    const desktop = await context.newPage();
    await desktop.goto(BASE_URL);
    await desktop.locator('.sidebar-item').filter({ hasText: '设置' }).click();
    await desktop.getByRole('button', { name: '亮色', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await desktop.getByRole('button', { name: '跟随系统', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await desktop.getByRole('button', { name: 'English', exact: true }).click();
    await page.getByRole('tab', { name: 'Clipboard' }).waitFor();
  } finally {
    await context.close();
  }
}

async function failedRefreshKeepsAStartedDraft(browser) {
  const { context, page } = await openTrayPanel(browser);
  try {
    await openMemoInTray(page);
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args) => command === 'memo_get'
        ? new Promise((_, reject) => { window.__FAIL_REFRESH__ = () => reject('memo 1 not found'); })
        : invoke(command, args);
      window.__MOCK_TAURI_EMIT__('workspace-changed', { id: 1 });
    });
    await page.waitForFunction(() => typeof window.__FAIL_REFRESH__ === 'function');
    const input = page.locator('.tray-memo-textarea');
    await input.fill('Typed during refresh');
    await page.evaluate(() => window.__FAIL_REFRESH__());
    await page.locator('.tray-markdown-pane [role="alert"]').waitFor();
    assert.equal(await input.inputValue({ timeout: 2000 }), 'Typed during refresh');
  } finally {
    await context.close();
  }
}

async function deleteAndCreateEntries(browser) {
  const { context, page } = await openTrayPanel(browser);
  try {
    // Clipboard: delete the first entry and confirm it disappears.
    await page.getByRole('tab', { name: '剪贴板' }).click();
    await page.locator('.tray-clip-row').first().waitFor();
    const before = await page.locator('.tray-clip-row').count();
    await page.locator('.tray-clip-row').first().locator('.tray-delete-btn').click();
    await page.waitForFunction((n) => document.querySelectorAll('.tray-clip-row').length === n, before - 1);

    // Memo: create a note, then delete it (two-step confirm).
    await page.getByRole('tab', { name: 'Markdown' }).click();
    await page.getByRole('button', { name: /新建/ }).click();
    await page.locator('.tray-title-input').fill('Panel delete note');
    await page.locator('.tray-memo-textarea').fill('to be deleted');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('button', { name: '已保存' }).waitFor();
    await page.getByRole('button', { name: /返回/ }).click();
    const row = page.locator('.tray-memo-row', { hasText: 'Panel delete note' });
    await row.waitFor();
    await row.locator('.tray-delete-btn').click();
    await row.locator('.tray-delete-btn').click();
    await page.waitForFunction(() =>
      !Array.from(document.querySelectorAll('.tray-memo-title')).some((el) => el.textContent?.includes('Panel delete note')));
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await staleTraySaveKeepsDraft(browser);
    await editsDuringSaveStayDirty(browser);
    await settingsReachAnOpenTrayPanel(browser);
    await failedRefreshKeepsAStartedDraft(browser);
    await deleteAndCreateEntries(browser);
    const { context, page } = await openTrayPanel(browser);
    try {
      // Tabs switch one feature at a time.
      assert.equal(await page.locator('.tray-translate-pane').isVisible(), true);
      assert.equal(await page.locator('.tray-clipboard-pane').isVisible(), false);
      assert.equal(await page.locator('.tray-markdown-pane').isVisible(), false);

      // Translate flow.
      await page.locator('.tray-translate-pane textarea').fill('Hello world');
      await page.getByRole('button', { name: '翻译', exact: true }).first().click();
      await page.locator('.tray-result-text', { hasText: 'Mock translation' }).waitFor();
      await page.evaluate(() => window.__MOCK_TAURI_FAIL_TRANSLATE_ONCE__());
      await page.getByRole('button', { name: '翻译', exact: true }).first().click();
      await page.locator('.tray-error[role="alert"]').waitFor();
      assert.match(await page.locator('.tray-error[role="alert"]').textContent(), /翻译失败/);

      // Pin toggle syncs with backend command.
      const pinBtn = page.locator('.tray-panel-icon-btn');
      assert.equal(await pinBtn.getAttribute('aria-pressed'), 'false');
      await pinBtn.click();
      assert.equal(await pinBtn.getAttribute('aria-pressed'), 'true');

      // Open main button triggers tray_panel_open_main.
      await page.locator('.tray-panel-open-main').click();

      // Clipboard tab search and isolation.
      await page.getByRole('tab', { name: '剪贴板' }).click();
      assert.equal(await page.locator('.tray-translate-pane').isVisible(), false);
      assert.equal(await page.locator('.tray-clipboard-pane').isVisible(), true);
      await page.locator('.tray-clipboard-pane input[type="search"]').fill('Clipboard text');
      assert.equal(await page.locator('.tray-clip-row').count(), 1);
      await page.locator('.tray-clip-row').getByRole('button', { name: '复制', exact: true }).click();
      await page.waitForFunction(() => window.__MOCK_TAURI_CLIPBOARD_WRITES__.some(write => write.type === 'text' && write.text.startsWith('Clipboard text')));
      await page.locator('.tray-clipboard-pane input[type="search"]').fill('');
      await page.locator('.tray-clip-row').nth(1).waitFor();
      await page.locator('.tray-clipboard-pane input[type="search"]').fill('a-very-long-clipboard-image-filename');
      await page.locator('.tray-clip-row').first().waitFor();
      await page.locator('.tray-clip-row').first().getByRole('button', { name: '复制', exact: true }).click();
      await page.waitForFunction(() => window.__MOCK_TAURI_CLIPBOARD_WRITES__.some(write => write.type === 'image' && write.mimeTypes.includes('image/png')));

      // Markdown tab: list -> open -> dirty guard -> external update banner -> save.
      await page.getByRole('tab', { name: 'Markdown' }).click();
      assert.equal(await page.locator('.tray-markdown-pane').isVisible(), true);
      await page.locator('.tray-memo-row', { hasText: 'Test Memo' }).click();
      await page.locator('.tray-memo-textarea').waitFor();
      await page.locator('.tray-memo-textarea').fill('Edited in tray panel');

      // Back button shows inline confirmation when dirty.
      await page.getByRole('button', { name: /返回/ }).click();
      await page.locator('.tray-confirm').waitFor();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await page.locator('.tray-memo-textarea').inputValue(), 'Edited in tray panel');

      // External update keeps local dirty draft and shows conflict banner.
      await page.evaluate(() => {
        window.__MOCK_TAURI_EMIT__('workspace-changed', { id: 1 });
      });
      await page.locator('.tray-banner', { hasText: '其他窗口' }).waitFor();
      assert.equal(await page.locator('.tray-memo-textarea').inputValue(), 'Edited in tray panel');

      // Save clears conflict and persists.
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('button', { name: '已保存' }).waitFor();

      // Create a new note.
      await page.getByRole('button', { name: /返回/ }).click();
      await page.getByRole('button', { name: /\+ 新建/ }).waitFor();
      await page.getByRole('button', { name: /\+ 新建/ }).click();
      await page.locator('.tray-title-input').fill('Unsaved new note');
      await page.getByRole('button', { name: /返回/ }).click();
      await page.locator('.tray-confirm').waitFor();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await page.locator('.tray-title-input').inputValue(), 'Unsaved new note');
      await page.locator('.tray-title-input').fill('Tray Quick Note');
      await page.locator('.tray-memo-textarea').fill('# Created from tray');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('button', { name: '已保存' }).waitFor();

      // Light and dark themes fit 380x520 without horizontal overflow.
      for (const theme of ['light', 'dark']) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
        const dimensions = await page.evaluate(() => ({ root: document.documentElement.scrollWidth > document.documentElement.clientWidth, panel: document.querySelector('.tray-panel').scrollWidth > document.querySelector('.tray-panel').clientWidth }));
        assert.equal(dimensions.root || dimensions.panel, false, `${theme} tray panel must not overflow horizontally`);
      }

      await page.keyboard.press('Escape');
      await page.waitForFunction(() => window.__MOCK_TAURI_COMMAND_CALLS__.some(call => call.command === 'tray_panel_hide'));

      // Verify expected IPC commands were invoked.
      const calls = await page.evaluate(() => window.__MOCK_TAURI_COMMAND_CALLS__.map((c) => c.command));
      for (const cmd of ['ai_translate', 'tray_panel_set_pinned', 'tray_panel_open_main', 'memo_update', 'memo_create']) {
        assert.ok(calls.includes(cmd), `expected IPC command ${cmd} to be called`);
      }

      console.log('tray panel tests passed');
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
