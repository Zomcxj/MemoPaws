const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const BASE = process.env.MEMOPAWS_E2E_BASE_URL || 'http://127.0.0.1:1430';
const mock = fs.readFileSync(path.join(__dirname, 'mock-tauri.js'), 'utf8');
const nav = (page, name) => page.locator('.sidebar').getByRole('button', { name, exact: true }).click();
async function textValue(locator, value) { await locator.page().waitForFunction(({ selector, value }) => document.querySelector(selector)?.value === value, { selector: await locator.evaluate(el => '.' + el.className.split(' ')[0]), value }); }
async function open(browser, extra) {
  const context = await browser.newContext({ viewport: { width: 1460, height: 960 } });
  const page = await context.newPage();
  await page.addInitScript(mock);
  if (extra) await page.addInitScript(extra);
  await page.goto(BASE);
  // The memo fixture can archive every seeded note before a later independent
  // context starts; wait for the persistent workbench shell, not a nonempty list.
  await page.locator('.workbench').waitFor();
  return { context, page };
}
async function metadata(browser) {
  const { context, page } = await open(browser);
  try {
    assert.equal(await page.locator('.workbench:visible').count(), 1);
    await page.locator('.workbench-clip img').waitFor();
    await nav(page, '备忘录');
    await page.locator('.memo-list-item').first().waitFor();
    const panes = await page.locator('.memo-page > nav, .memo-page > aside, .memo-page > main').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().x));
    assert.ok(panes[0] < panes[1] && panes[1] < panes[2], 'category/list/editor must be three distinct columns');
    await page.locator('.memo-list-item').filter({ hasText: 'Test Memo' }).click();
    await page.locator('.memo-editor').fill('UNSAVED DRAFT');
    await page.locator('.memo-tags-row').getByRole('button', { name: '固定', exact: true }).click();
    await page.locator('.memo-tags-row').getByRole('button', { name: '取消固定', exact: true }).waitFor();
    assert.equal(await page.locator('.memo-editor').inputValue(), 'UNSAVED DRAFT', 'pin must not discard draft');
    let dialogs = 0;
    page.on('dialog', async dialog => { dialogs++; await dialog.dismiss(); });
    await page.locator('.memo-categories').getByRole('button', { name: '归档', exact: true }).click();
    assert.equal(await page.locator('.memo-editor').inputValue(), 'UNSAVED DRAFT');
    assert.equal(dialogs, 0, 'filtering without replacing the editor needs no discard confirmation');
    await page.locator('.memo-categories').getByRole('button', { name: '全部笔记', exact: true }).click();
    await page.locator('.memo-save').click();
    await page.locator('.memo-save:not(:disabled)').waitFor();
    await page.locator('.memo-tags-row').getByRole('button', { name: '归档', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.memo-list-item').length === 1);
    await page.locator('.memo-search input').fill('Test');
    await page.locator('.memo-state').filter({ hasText: '没有匹配' }).waitFor();
    await page.locator('.memo-categories').getByRole('button', { name: '归档', exact: true }).click();
    await page.locator('.memo-list-item').filter({ hasText: 'Test Memo' }).waitFor();
    assert.equal(await page.locator('.memo-list-item').count(), 1);
    await page.locator('.memo-list-item').first().click();
    await page.locator('.memo-tags-row').getByRole('button', { name: '恢复归档', exact: true }).click();
    await nav(page, '工作台');
    await page.locator('.workbench-pinned').getByRole('button', { name: /Test Memo/ }).waitFor();
    console.log('  metadata, archive/search filters, draft-safe pin, cross-page refresh: ok');
  } finally { await context.close(); }
}
async function workbenchPresentation(browser) {
  const { context, page } = await open(browser);
  try {
    for (const theme of ['light', 'dark']) {
      await page.evaluate(themeName => {
        document.documentElement.dataset.theme = themeName;
        document.documentElement.dataset.glass = 'on';
      }, theme);
      const capture = page.locator('.workbench-capture');
      const create = page.locator('.workbench-new');
      const styles = await Promise.all([capture, create].map(button => button.evaluate(element => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, color: style.color, border: style.borderTopColor, height: element.getBoundingClientRect().height };
      })));
      assert.ok(styles.every(style => style.height >= 34 && style.background !== 'rgba(0, 0, 0, 0)' && style.border !== 'rgb(0, 0, 0)'), `${theme} workbench actions must have explicit themed button styling`);
      assert.notEqual(styles[0].background, styles[1].background, 'capture and create actions must have distinct hierarchy');
      assert.ok(styles.every(style => style.color !== 'rgba(0, 0, 0, 0)'), `${theme} button labels must remain readable`);
      assert.equal(await page.locator('.workbench-card').count(), 3, 'clipboard, pinned and recent must be separate cards');
      assert.equal(await page.locator('.workbench-side-cards .workbench-card').count(), 2);
      assert.equal(await page.locator('.workbench-search svg').count(), 1);
      const pinned = await page.locator('.workbench-pinned').boundingBox();
      const recent = await page.locator('.workbench-recent').boundingBox();
      assert.ok(recent.y > pinned.y + pinned.height - 2, 'recent card must have a visible gap below pinned card');
    }
    await page.setViewportSize({ width: 620, height: 720 });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; document.documentElement.dataset.glass = 'on'; });
    const dimensions = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, root: document.querySelector('.workbench').scrollWidth, content: document.querySelector('.workbench').clientWidth }));
    assert.ok(dimensions.scroll <= dimensions.client && dimensions.root <= dimensions.content, `narrow workbench must not overflow horizontally: ${JSON.stringify(dimensions)}`);
    console.log('  themed workbench actions, card hierarchy, readable text and narrow layout: ok');
  } finally { await context.close(); }
}
async function memoControlsTheme(browser) {
  const { context, page } = await open(browser);
  try {
    await nav(page, '备忘录');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(name => { document.documentElement.dataset.theme = name; }, theme);
      const results = await page.evaluate(() => {
        const inspect = selector => {
          const element = document.querySelector(selector);
          const style = getComputedStyle(element);
          return { background: style.backgroundColor, color: style.color, border: style.borderTopStyle, borderColor: style.borderTopColor, font: style.fontFamily, scheme: style.colorScheme, width: element.getBoundingClientRect().width, scroll: element.scrollWidth, client: element.clientWidth };
        };
        return {
          primary: inspect('.memo-rail-buttons button:first-child'),
          neutral: inspect('.memo-rail-buttons button:nth-child(2)'),
          danger: inspect('.memo-rail-buttons .danger'),
          batchInput: inspect('.memo-library-tools input'),
          batchButton: inspect('.memo-library-tools button'),
          categorySelect: inspect('.memo-categories select'),
          disabled: (() => { const button = document.querySelector('.memo-library-tools button'); button.disabled = true; const s = getComputedStyle(button); return { opacity: s.opacity, cursor: s.cursor }; })(),
          overflow: document.querySelector('.memo-page').scrollWidth <= document.querySelector('.memo-page').clientWidth,
          tokens: (() => { const probe = document.createElement('div'); document.body.append(probe); const value = name => { probe.style.backgroundColor = `var(${name})`; return getComputedStyle(probe).backgroundColor; }; const result = { neutral: value('--bg-neutral-button'), input: value('--bg-input'), accent: value('--accent'), error: value('--error') }; probe.remove(); return result; })(),
        };
      });
      assert.equal(results.primary.background, results.tokens.accent, `${theme} new button must use accent`);
      assert.equal(results.neutral.background, results.tokens.neutral, `${theme} neutral action must use neutral theme token`);
      assert.equal(results.danger.color, results.tokens.error, `${theme} delete action must use error color`);
      assert.equal(results.categorySelect.background, results.tokens.input, `${theme} category select must use input theme token`);
      assert.equal(results.categorySelect.scheme, theme, `${theme} select must use matching color scheme`);
      for (const key of ['batchInput', 'batchButton', 'categorySelect']) {
        assert.equal(results[key].border, 'solid', `${theme} ${key} needs a visible border`);
        assert.notEqual(results[key].background, 'rgba(0, 0, 0, 0)', `${theme} ${key} must have a themed background`);
        assert.notEqual(results[key].color, 'rgba(0, 0, 0, 0)', `${theme} ${key} must have readable text`);
      }
      assert.equal(results.disabled.cursor, 'not-allowed', `${theme} disabled buttons need a disabled cursor`);
      assert.ok(Number(results.disabled.opacity) < 1, `${theme} disabled buttons need a disabled appearance`);
      assert.ok(results.overflow, `${theme} memo controls must not overflow horizontally`);
    }
    console.log('  memo controls follow light/dark theme, disabled state and fit: ok');
  } finally { await context.close(); }
}
async function navigation(browser) {
  const { context, page } = await open(browser);
  try {
    const search = page.locator('.workbench-search input');
    await search.fill('Memo');
    await page.locator('.workbench-results article').nth(1).waitFor();
    await search.press('ArrowDown');
    await search.press('ArrowUp');
    await search.press('Enter');
    await page.locator('.memo-page:visible').waitFor();
    await textValue(page.locator('.memo-title'), 'Test Memo');
    await page.locator('.memo-editor').fill('KEEP ME');
    await page.evaluate(() => window.__MOCK_TAURI_EMIT__('global-shortcut', 'global_search'));
    await page.locator('.global-search-input').fill('Second');
    const secondResult = page.locator('.global-search-result').filter({ hasText: 'Second Memo' });
    await secondResult.waitFor();
    let dialogs = 0;
    page.once('dialog', async d => { dialogs++; await d.dismiss(); });
    await secondResult.click();
    assert.equal(dialogs, 1);
    assert.equal(await page.locator('.memo-editor').inputValue(), 'KEEP ME');
    assert.equal(await page.locator('.memo-title').inputValue(), 'Test Memo');
    page.once('dialog', d => d.accept());
    await secondResult.click();
    await textValue(page.locator('.memo-title'), 'Second Memo');
    console.log('  keyboard exact navigation, canceled dirty request, single confirmation: ok');
  } finally { await context.close(); }
}
async function batch(browser) {
  const { context, page } = await open(browser, () => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'memo_batch_update_tags') return original(command, { ...args, ids: [...args.ids, 999] });
      return original(command, args);
    };
  });
  try {
    await nav(page, '备忘录');
    await page.locator('.memo-list-row').filter({ hasText: 'Test Memo' }).getByRole('checkbox').check();
    await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).click();
    await page.locator('.memo-editor').fill('UNRELATED DRAFT');
    await page.getByRole('textbox', { name: '输入标签', exact: true }).fill('work');
    await page.getByRole('button', { name: '批量加标签', exact: true }).click();
    await page.locator('.memo-error').filter({ hasText: '999' }).waitFor();
    assert.equal(await page.locator('.memo-editor').inputValue(), 'UNRELATED DRAFT');
    assert.ok((await page.locator('.memo-list-row').filter({ hasText: 'Test Memo' }).textContent()).includes('#work'));
    console.log('  batch latest-store partial failure and unrelated draft retention: ok');
  } finally { await context.close(); }
}
async function affectedBatchDraftFailure(browser) {
  const { context, page } = await open(browser, () => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'memo_batch_update_tags') return Promise.resolve({ updated: 0, failed: [[1, 'injected failure']] });
      return original(command, args);
    };
  });
  try {
    page.on('dialog', dialog => dialog.accept());
    await nav(page, '备忘录');
    const row = page.locator('.memo-list-row').filter({ hasText: 'Test Memo' });
    await row.getByRole('checkbox').check();
    await row.locator('.memo-list-item').click();
    await page.locator('.memo-editor').fill('AFFECTED DRAFT');
    await page.getByRole('textbox', { name: '输入标签', exact: true }).fill('failed-tag');
    await page.getByRole('button', { name: '批量加标签', exact: true }).click();
    await page.locator('.memo-error').filter({ hasText: 'injected failure' }).waitFor();
    assert.equal(await page.locator('.memo-editor').inputValue(), 'AFFECTED DRAFT');
    console.log('  affected batch failure retains selected dirty draft: ok');
  } finally { await context.close(); }
}
async function staleAndEntries(browser) {
  const { context, page } = await open(browser, () => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = (command, args) => {
      if (command === 'global_search') return new Promise(resolve => setTimeout(() => original(command, args).then(resolve), 120));
      if (command === 'memo_get') return new Promise(resolve => setTimeout(() => original(command, args).then(resolve), args.id === 1 ? 180 : 5));
      return original(command, args);
    };
  });
  try {
    const search = page.locator('.workbench-search input');
    await search.fill('Test');
    await search.fill('');
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.workbench-results article').count(), 0, 'cleared workbench search must discard delayed results');
    await search.fill('Memo');
    await page.locator('.workbench-results article').nth(0).waitFor();
    await page.locator('.workbench-results article').nth(0).getByRole('button').first().click();
    await page.locator('.workbench-results article').nth(1).getByRole('button').first().click();
    await page.locator('.memo-title').waitFor();
    await page.waitForFunction(() => document.querySelector('.memo-title')?.value === 'Second Memo');
    await page.evaluate(() => window.__MOCK_TAURI_EMIT__('global-shortcut', 'global_search'));
    await page.locator('.global-search-input').fill('Test');
    await page.waitForFunction(() => window.__MOCK_TAURI_COMMAND_CALLS__.some(call => call.command === 'global_search' && call.args?.query === 'Test'));
    await page.locator('.global-search-input').fill('');
    await page.waitForTimeout(250);
    assert.equal(await page.locator('.global-search-result').count(), 0, 'cleared global search must discard delayed results');
    await page.keyboard.press('Escape');
    await nav(page, '工作台');
    await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    await page.locator('.memo-page:visible').waitFor();
    await page.locator('.memo-title').waitFor();
    await nav(page, '工作台');
    await page.getByRole('button', { name: '截图', exact: true }).click();
    await page.waitForFunction(() => window.__MOCK_TAURI_COMMAND_CALLS__.some(call => call.command === 'capture_session_begin'));
    console.log('  stale search discard, A/B exact navigation, new-note and capture entries: ok');
  } finally { await context.close(); }
}
async function archiveFirstVisit(browser) {
  const { context, page } = await open(browser);
  try {
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('memo_set_workspace_flag', { id: 2, flag: 'archived', value: true }));
    await nav(page, '备忘录');
    await page.locator('.memo-categories').getByRole('button', { name: '归档', exact: true }).click();
    await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).waitFor();
    await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).click();
    await page.locator('.memo-tags-row').getByRole('button', { name: '恢复归档', exact: true }).click();
    await page.locator('.memo-save:not(:disabled)').waitFor();
    await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).waitFor({ state: 'detached' });
    await page.locator('.memo-categories').getByRole('button', { name: '全部笔记', exact: true }).click();
    await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).waitFor();
    console.log('  first archive category entry loads and restores archived notes: ok');
  } finally { await context.close(); }
}
async function archiveExactCrud(browser) {
  for (const action of ['save', 'delete']) {
    const { context, page } = await open(browser, () => {
      const original = window.__TAURI_INTERNALS__.invoke;
      let archivedFixtureApplied = false;
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === 'memo_workspace_list') {
          if (!archivedFixtureApplied) {
            archivedFixtureApplied = true;
            await original('memo_set_workspace_flag', { id: 1, flag: 'archived', value: true });
          }
        }
        // Model an already-displayed search result whose note was archived elsewhere.
        if (command === 'global_search') return [{ source: 'memo', id: 1, title: 'Test Memo', text: 'Archived exact target', time: '' }];
        return original(command, args);
      };
    });
    try {
      await nav(page, '备忘录');
      await page.locator('.memo-list-item').filter({ hasText: 'Second Memo' }).waitFor();
      assert.equal(await page.locator('.memo-list-item').filter({ hasText: 'Test Memo' }).count(), 0);
      await exactOpen(page, 'Test');
      await textValue(page.locator('.memo-title'), 'Test Memo');
      await page.locator('.memo-tags-row').getByRole('button', { name: '恢复归档', exact: true }).waitFor();
      if (action === 'save') {
        await page.locator('.memo-editor').fill('ARCHIVED EDIT');
        await page.locator('.memo-save').click();
        await page.locator('.memo-save:not(:disabled)').waitFor();
        const writes = await page.evaluate(() => window.__MOCK_TAURI_COMMAND_CALLS__.filter(call => ['memo_create', 'memo_update'].includes(call.command)));
        assert.deepEqual(writes.map(call => call.command), ['memo_update']);
        assert.equal(writes[0].args.memo.id, 1);
        assert.equal(await page.locator('.memo-editor').inputValue(), 'ARCHIVED EDIT');
        await page.locator('.memo-tags-row').getByRole('button', { name: '恢复归档', exact: true }).waitFor();
      }
      page.once('dialog', dialog => dialog.accept());
      await page.locator('.memo-rail-buttons').getByRole('button', { name: '删除', exact: true }).click();
      await page.waitForFunction(() => window.__MOCK_TAURI_COMMAND_CALLS__.some(call => call.command === 'memo_delete' && call.args.id === 1));
      await page.locator('.memo-save:not(:disabled)').waitFor();
      assert.equal(await page.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke('memo_workspace_list', { includeArchived: true })).some(entry => entry.memo.id === 1)), false);
      console.log(`  archived exact-open ${action} and delete persisted note: ok`);
    } finally { await context.close(); }
  }
}
async function exactOpen(page, query) {
  await page.evaluate(() => window.__MOCK_TAURI_EMIT__('global-shortcut', 'global_search'));
  await page.locator('.global-search-input').fill(query);
  await page.locator('.global-search-result').filter({ hasText: query }).first().click();
}
async function staleWriteDoesNotNavigate(browser) {
  for (const action of ['save', 'pin', 'archive']) {
    const { context, page } = await open(browser, () => {
      const original = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args) => ['memo_update', 'memo_set_workspace_flag'].includes(command)
        ? new Promise((resolve, reject) => { window.__RELEASE_MEMO_WRITE__ = () => original(command, args).then(resolve, reject); })
        : original(command, args);
    });
    try {
      page.on('dialog', dialog => dialog.accept());
      await nav(page, '备忘录');
      await page.locator('.memo-list-item').filter({ hasText: 'Test Memo' }).click();
      if (action === 'save') {
        await page.locator('.memo-editor').fill('SAVED A');
        await page.locator('.memo-save').click();
      } else {
        await page.locator('.memo-tags-row').getByRole('button', { name: action === 'pin' ? '固定' : '归档', exact: true }).click();
      }
      await page.waitForFunction(() => typeof window.__RELEASE_MEMO_WRITE__ === 'function');
      await exactOpen(page, 'Second Memo');
      await textValue(page.locator('.memo-title'), 'Second Memo');
      await page.evaluate(() => window.__RELEASE_MEMO_WRITE__());
      await page.locator('.memo-save:not(:disabled)').waitFor();
      assert.equal(await page.locator('.memo-title').inputValue(), 'Second Memo');
      assert.equal(await page.locator('.memo-tags-row').getByRole('button', { name: '固定', exact: true }).count(), 1);
      assert.equal(await page.locator('.memo-tags-row').getByRole('button', { name: '归档', exact: true }).count(), 1);
      const entries = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('memo_workspace_list', { includeArchived: true }));
      const a = entries.find(entry => entry.memo.id === 1);
      assert.equal(action === 'save' ? a.memo.content : a[action === 'pin' ? 'pinned' : 'archived'], action === 'save' ? 'SAVED A' : true);
      console.log(`  delayed A ${action} does not replace B exact selection or flags: ok`);
    } finally { await context.close(); }
  }
}
async function staleDesktopSaveKeepsDraft(browser) {
  const { context, page } = await open(browser);
  try {
    await nav(page, '备忘录');
    await page.locator('.memo-list-item').filter({ hasText: 'Test Memo' }).click();
    await page.locator('.memo-editor').fill('Desktop draft');
    await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const memo = await invoke('memo_get', { id: 1 });
      await invoke('memo_update', { memo: { ...memo, content: 'Saved by tray' } });
    });
    await page.locator('.memo-save').click();
    await page.locator('.memo-save:not(:disabled)').waitFor();
    const memo = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('memo_get', { id: 1 }));
    assert.equal(memo.content, 'Saved by tray', 'a stale desktop save must not overwrite the newer note');
    await page.locator('.memo-error', { hasText: '其他窗口' }).waitFor();
    assert.equal(await page.locator('.memo-editor').inputValue(), 'Desktop draft');
  } finally { await context.close(); }
}
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const failures = [];
    for (const test of [metadata, workbenchPresentation, memoControlsTheme, navigation, batch, affectedBatchDraftFailure, staleAndEntries, archiveFirstVisit, archiveExactCrud, staleWriteDoesNotNavigate, staleDesktopSaveKeepsDraft]) {
      if (process.env.WORKSPACE_TESTS && !process.env.WORKSPACE_TESTS.split(',').includes(test.name)) continue;
      try { await test(browser); } catch (error) { console.error(test.name, error); failures.push(test.name); }
    }
    assert.deepEqual(failures, [], 'workspace scenarios failed');
  }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
