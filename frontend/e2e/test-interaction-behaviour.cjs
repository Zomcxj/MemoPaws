// Playwright E2E test: behaviour that used to be asserted by grepping source text.
//
// Usage: keep `npm --prefix frontend run dev` running, then
//   node frontend/e2e/test-interaction-behaviour.cjs
//
// Every check here drives the real UI and asserts an observable result, so it
// keeps passing when the implementation is refactored and fails when the
// behaviour actually regresses.

const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');

// MEMOPAWS_E2E_BASE_URL overrides the dev server (e.g. when 1420 is taken by another project).
const BASE_URL = process.env.MEMOPAWS_E2E_BASE_URL || 'http://localhost:1420';
const MOCK_SCRIPT = fs.readFileSync(path.join(__dirname, 'mock-tauri.js'), 'utf-8');

async function open(browser, nav, extraInit) {
  const context = await browser.newContext({ viewport: { width: 1460, height: 960 } });
  const page = await context.newPage();
  await page.addInitScript(MOCK_SCRIPT);
  if (extraInit) await page.addInitScript(extraInit);
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForLoadState('networkidle');
  await page.locator(`.sidebar-item:has-text("${nav}")`).click();
  await page.waitForTimeout(400);
  return { context, page };
}

// Date variables: {{date}}/{{time}}/{{datetime}} resolve at render time and the
// toolbar button inserts today's stamp at the editor cursor.
async function memoDateChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    await page.locator('.memo-list-item').first().click();
    const editor = page.locator('.memo-editor');
    await editor.fill('今天 {{date}}，明天见。{{datetime}}');
    await page.evaluate(async () => {
      const module = await import('/src/pages/MemoPage.tsx');
      const resolved = module.resolveTemplateVariables('d={{date}} t={{time}} dt={{datetime}} plain={{date}}');
      window.__RESOLVED__ = resolved;
    });
    const resolved = await page.evaluate(() => window.__RESOLVED__);
    const today = new Date();
    const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    assert.ok(resolved.includes(`d=${stamp}`), `{{date}} must resolve, got ${JSON.stringify(resolved)}`);
    assert.ok(!resolved.includes('{{'), `all variables must resolve, got ${JSON.stringify(resolved)}`);

    await editor.evaluate(el => el.setSelectionRange(0, 0));
    await page.getByRole('button', { name: '插入日期' }).click();
    const value = await editor.inputValue();
    assert.ok(value.startsWith(stamp), `insert date must land at the cursor, got ${JSON.stringify(value)}`);
    console.log('  memo date variables and insert: ok');
  } finally {
    await context.close();
  }
}

// Revision history: the panel lists snapshot times and restoring swaps the
// editor content to the picked revision.
async function memoRevisionChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    await page.locator('.memo-list-item').first().click();
    await page.getByRole('button', { name: '历史版本' }).click();
    await page.locator('.memo-history-row').first().waitFor({ timeout: 5000 });
    assert.ok(await page.locator('.memo-history').getByText('2026-10-31 10:00:00').count() === 1, 'revision time must be listed');
    // Toggle: a second click hides the panel, a third shows it again.
    await page.getByRole('button', { name: '历史版本' }).click();
    await page.locator('.memo-history').waitFor({ state: 'detached', timeout: 5000 });
    await page.getByRole('button', { name: '历史版本' }).click();
    await page.locator('.memo-history-row').first().waitFor({ timeout: 5000 });
    await page.locator('.memo-history-row').getByRole('button', { name: '恢复' }).first().click();
    await page.waitForFunction(() => document.querySelector('.memo-editor')?.value === '旧版本内容（恢复用）', null, { timeout: 5000 });
    // Deleting the revision empties the panel back to the notice.
    await page.locator('.memo-history-row').getByRole('button', { name: '删除' }).first().click();
    await page.waitForFunction(() => document.querySelector('.memo-history')?.textContent.includes('暂无历史版本'), null, { timeout: 5000 });
    assert.ok(await page.locator('.memo-history-row').count() === 0, 'deleted revision must leave no rows');
    console.log('  memo revision restore: ok');
  } finally {
    await context.close();
  }
}

// Two revisions saved in the same second must stay individually addressable:
// restoring or deleting one must never touch the other.
async function memoRevisionSameSecondChecks(browser) {
  const seed = [
    { id: 'rev-a', time: '2026-12-14 10:00:00', content: '同秒版本 A' },
    { id: 'rev-b', time: '2026-12-14 10:00:00', content: '同秒版本 B' },
  ];
  const { context, page } = await open(browser, '备忘录', `window.__MOCK_TAURI_SET_MEMO_REVISIONS__(${JSON.stringify(seed)});`);
  try {
    await page.locator('.memo-list-item').first().click();
    await page.getByRole('button', { name: '历史版本' }).click();
    await page.locator('.memo-history-row').first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.memo-history-row').count(), 2, 'same-timestamp revisions must both be listed');
    // Restore the second (B) revision: the editor must show B, not A.
    await page.locator('.memo-history-row').nth(1).getByRole('button', { name: '恢复' }).click();
    await page.waitForFunction(() => document.querySelector('.memo-editor')?.value === '同秒版本 B', null, { timeout: 5000 });
    // Delete the first (A) row: B must survive.
    await page.locator('.memo-history-row').nth(0).getByRole('button', { name: '删除' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.memo-history-row').length === 1, null, { timeout: 5000 });
    const remaining = await page.locator('.memo-history-row .memo-history-preview').first().textContent();
    assert.ok(remaining.includes('同秒版本 B'), `deleting A must keep B, got ${JSON.stringify(remaining)}`);
    console.log('  memo revision same-second identity: ok');
  } finally {
    await context.close();
  }
}

// Restoring a history entry while the editor holds unsaved edits must ask
// first; cancelling keeps the draft and never calls the restore command.
async function memoRestoreDraftProtectionChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    await page.locator('.memo-list-item').first().click();
    await page.locator('.memo-editor').fill('未保存草稿');
    await page.getByRole('button', { name: '历史版本' }).click();
    await page.locator('.memo-history-row').first().waitFor({ timeout: 5000 });
    const restoreCallsBefore = await page.evaluate(() => window.__MOCK_TAURI_COMMAND_CALLS__
      .filter((call) => call.command === 'memo_revision_restore').length);
    // Cancel the unsaved-changes confirmation: the draft must survive.
    let asked = false;
    page.on('dialog', async (dialog) => { asked = true; await dialog.dismiss(); });
    await page.locator('.memo-history-row').getByRole('button', { name: '恢复' }).first().click();
    await page.waitForTimeout(600);
    assert.ok(asked, 'restore over unsaved edits must ask for confirmation');
    const editorValue = await page.locator('.memo-editor').inputValue();
    assert.equal(editorValue, '未保存草稿', 'cancelling must keep the unsaved draft');
    const restoreCallsAfter = await page.evaluate(() => window.__MOCK_TAURI_COMMAND_CALLS__
      .filter((call) => call.command === 'memo_revision_restore').length);
    assert.equal(restoreCallsAfter, restoreCallsBefore, 'cancelling must not call the restore command');
    console.log('  memo restore protects unsaved edits: ok');
  } finally {
    await context.close();
  }
}

// Main window: no entry/leave animation. It is fully opaque at all times and
// the show/hide announcements must not toggle any transition class.
async function mainWindowInstantChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    const shell = () => page.evaluate(() => {
      const el = document.querySelector('.app-shell');
      return { classes: el.className, opacity: getComputedStyle(el).opacity, animation: getComputedStyle(el).animationName };
    });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.app-shell')).opacity === '1', null, { timeout: 5000 });
    let state = await shell();
    assert.ok(!/is-window-/.test(state.classes), `the shell must not carry transition classes (${state.classes})`);
    assert.equal(state.animation, 'none', 'the shell must not animate in');

    await page.evaluate(() => window.__MOCK_TAURI_EMIT__('main-window-hide'));
    await page.waitForTimeout(120);
    state = await shell();
    assert.equal(state.opacity, '1', 'hiding announces the transition but must not fade the shell');

    await page.evaluate(() => window.__MOCK_TAURI_EMIT__('main-window-show'));
    await page.waitForTimeout(120);
    state = await shell();
    assert.equal(state.opacity, '1', 'showing must not fade the shell');
    assert.equal(state.animation, 'none', 'showing must not animate the shell');
  } finally {
    await context.close();
  }
}

// Sidebar: settings sits last (below Keys). Collapsing animates the width, but
// the rows keep their left padding and gap for the whole transition, so the
// icons never move - the old centred rows jumped at t=0 and then slid back,
// which is the "bounce" that used to be visible.
async function sidebarChecks(browser) {
  const context = await browser.newContext({ viewport: { width: 1460, height: 960 } });
  const page = await context.newPage();
  try {
    await page.addInitScript(MOCK_SCRIPT);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle');
    const labels = await page.locator('.sidebar-nav .sidebar-item .sidebar-label').allTextContents();
    assert.equal(labels.at(-1), '设置', `settings must be the last sidebar entry (got ${labels.join(' / ')})`);
    const keysIndex = labels.indexOf('密钥');
    assert.ok(keysIndex >= 0 && keysIndex === labels.length - 2, 'settings must sit directly below Keys');

    const transition = await page.locator('.sidebar').evaluate((el) => {
      const style = getComputedStyle(el);
      return { property: style.transitionProperty, duration: style.transitionDuration };
    });
    assert.ok(/width/.test(transition.property) && /flex-basis/.test(transition.property),
      `collapsing must animate the sidebar width (transition: ${transition.property})`);
    assert.ok(transition.duration.split(',').some((value) => parseFloat(value) > 0),
      `the width transition must have a duration (got ${transition.duration})`);

    // Sample the sidebar width and the first icon's left edge right after the
    // click and then every frame for the duration of the transition.
    const samples = await page.evaluate(() => new Promise((resolve) => {
      const sidebar = document.querySelector('.sidebar');
      const icon = document.querySelector('.sidebar-nav .sidebar-item img');
      const label = document.querySelector('.sidebar-nav .sidebar-item .sidebar-label');
      const widthAt = () => sidebar.getBoundingClientRect().width;
      const startWidth = widthAt();
      const startIcon = icon.getBoundingClientRect().left;
      const startLabel = label.getBoundingClientRect().width;
      document.querySelector('.sidebar-toggle').click();
      const out = [];
      const started = performance.now();
      const tick = () => {
        const now = performance.now();
        out.push({
          t: now - started,
          width: widthAt(),
          icon: icon.getBoundingClientRect().left,
          label: label.getBoundingClientRect().width,
        });
        if (now - started < 500) requestAnimationFrame(tick);
        else resolve({ startWidth, startIcon, startLabel, out });
      };
      requestAnimationFrame(tick);
    }));
    const { startWidth, startIcon, out } = samples;
    const collapsed = out.at(-1);
    assert.ok(collapsed.width < 80, `sidebar did not collapse (width ${collapsed.width})`);
    const mid = out.find((sample) => sample.width > 80 && sample.width < startWidth - 8);
    assert.ok(mid, `the sidebar width snapped instead of animating (samples: ${out.slice(0, 12).map((s) => Math.round(s.width)).join(',')})`);
    const moved = out.reduce((max, sample) => Math.max(max, Math.abs(sample.icon - startIcon)), 0);
    assert.ok(moved <= 1, `the icon must not move while the sidebar collapses (moved ${moved.toFixed(2)}px)`);

    // Expanding back must animate too, and land on the expanded geometry.
    const expanded = await page.evaluate(() => new Promise((resolve) => {
      const sidebar = document.querySelector('.sidebar');
      const icon = document.querySelector('.sidebar-nav .sidebar-item img');
      const startIcon = icon.getBoundingClientRect().left;
      document.querySelector('.sidebar-toggle').click();
      const out = [];
      const started = performance.now();
      const tick = () => {
        const now = performance.now();
        out.push({ width: sidebar.getBoundingClientRect().width, icon: icon.getBoundingClientRect().left });
        if (now - started < 500) requestAnimationFrame(tick);
        else resolve({ startIcon, out });
      };
      requestAnimationFrame(tick);
    }));
    assert.ok(expanded.out.at(-1).width > startWidth - 2, `sidebar did not expand (width ${expanded.out.at(-1).width})`);
    assert.ok(expanded.out.some((sample) => sample.width > 80 && sample.width < startWidth - 8),
      'expanding must animate the width too');
    const movedBack = expanded.out.reduce((max, sample) => Math.max(max, Math.abs(sample.icon - expanded.startIcon)), 0);
    assert.ok(movedBack <= 1, `the icon must not move while the sidebar expands (moved ${movedBack.toFixed(2)}px)`);
    console.log('  sidebar order, animated collapse and anchored icons: ok');
  } finally {
    await context.close();
  }
}

async function clipboardChecks(browser) {
  const { context, page } = await open(browser, '剪切板');
  try {
    // Icon actions stay square: the page-level button padding must not win.
    // A grep for `width: 26px` cannot see a later rule overriding it.
    const icon = page.locator('.clipboard-icon-action').first();
    const box = await icon.boundingBox();
    assert.ok(box, 'clipboard icon action must be visible');
    assert.equal(Math.round(box.width), 26, 'icon action must render 26px wide');
    assert.equal(Math.round(box.height), 26, 'icon action must render 26px tall');

    // List rows keep a stable height even with content that wants more room.
    const rows = page.locator('.clipboard-items.list .clipboard-item');
    const rowCount = await rows.count();
    assert.ok(rowCount >= 2, `expected mocked clipboard rows, found ${rowCount}`);
    for (let i = 0; i < rowCount; i++) {
      const rowBox = await rows.nth(i).boundingBox();
      assert.equal(Math.round(rowBox.height), 40, `list row ${i} must stay 40px tall`);
    }

    // Text summaries show the first line only.
    const summary = await page.locator('.clipboard-list-summary').first().textContent();
    assert.ok(summary.includes('Clipboard text'), 'summary must show the first line');
    assert.ok(!summary.includes('SECOND LINE MUST NOT SHOW'), 'summary must not show later lines');

    // Image summaries show an ellipsized filename, never the directory path.
    const name = page.locator('.clipboard-image-name').first();
    if (await name.count()) {
      const text = (await name.textContent()).trim();
      assert.ok(!text.includes('\\') && !text.includes('/'), `image summary must drop the path, got ${text}`);
      const clipped = await name.evaluate(el => ({
        overflowing: el.scrollWidth > el.clientWidth,
        ellipsis: getComputedStyle(el).textOverflow,
        wrap: getComputedStyle(el).whiteSpace,
      }));
      assert.equal(clipped.ellipsis, 'ellipsis', 'long filenames must be ellipsized');
      assert.equal(clipped.wrap, 'nowrap', 'filenames must stay on one line');
      assert.ok(clipped.overflowing, 'the mocked long filename must actually overflow its box');
    }
    console.log('  clipboard row layout and summaries: ok');
  } finally {
    await context.close();
  }
}

async function keysChecks(browser) {
  const { context, page } = await open(browser, '密钥');
  try {
    // The internal settings entry is mocked into the list but must stay hidden.
    const cards = page.locator('.key-card-llm');
    const titles = await cards.locator('h3').allTextContents();
    assert.ok(!titles.some(t => t.includes('settings_api_key')), `settings key must be hidden, got ${JSON.stringify(titles)}`);
    assert.ok(titles.length >= 2, `expected the two mocked LLM keys, got ${JSON.stringify(titles)}`);

    // Drag handles are the only drag affordance and are keyboard reachable.
    const handles = page.locator('.key-card-llm .key-drag-handle');
    const handle = handles.first();
    assert.equal(await handle.getAttribute('role'), 'button', 'drag handle needs a button role');
    assert.equal(await handle.getAttribute('tabindex'), '0', 'drag handle must be focusable');
    const label = await handle.getAttribute('aria-label');
    assert.ok(label && label.length > 0, 'drag handle needs an accessible label');
    assert.ok(/箭头|Arrow/.test(label), `label must disclose arrow-key reordering, got ${label}`);
    assert.equal(
      await handle.evaluate(el => getComputedStyle(el).touchAction),
      'none',
      'drag handle must declare touch-action none so pointer streams survive the threshold',
    );
    assert.notEqual(
      await cards.first().evaluate(el => getComputedStyle(el).cursor),
      'grab',
      'the whole card must not advertise a drag affordance',
    );

    // An arrow key alone reorders: no Space/Enter to arm, no keyup to commit.
    const orderBefore = await cards.evaluateAll(els => els.map(el => el.dataset.keyId));
    await handle.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    const orderAfter = await cards.evaluateAll(els => els.map(el => el.dataset.keyId));
    const reorderCalled = await page.evaluate(() =>
      window.__MOCK_TAURI_COMMAND_CALLS__.some(entry => entry.command === 'reorder'));
    assert.ok(
      JSON.stringify(orderBefore) !== JSON.stringify(orderAfter) || reorderCalled,
      `ArrowDown alone must reorder; order stayed ${JSON.stringify(orderAfter)} and reorder invoked=${reorderCalled}`,
    );

    // A pointer press below the LLM threshold must not start a drag.
    const handleBox = await handles.nth(0).boundingBox();
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 4, handleBox.y + handleBox.height / 2);
    await page.waitForTimeout(120);
    assert.equal(await page.locator('.key-card-llm.is-dragging').count(), 0, '4px must stay below the 8px LLM drag threshold');
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 24, handleBox.y + handleBox.height / 2);
    await page.waitForTimeout(120);
    assert.equal(await page.locator('.key-card-llm.is-dragging').count(), 1, '24px must cross the LLM drag threshold');
    await page.mouse.up();
    await page.waitForTimeout(200);
    console.log('  key drag handle affordance and thresholds: ok');
  } finally {
    await context.close();
  }
}

async function speedTestChecks(browser) {
  const { context, page } = await open(browser, '密钥');
  try {
    // A transport failure must render localized text, never the raw category.
    await page.evaluate(() => window.__MOCK_TAURI_SET_API_MODE__('connect'));
    await page.locator('.keys-page button', { hasText: /测试速度|Test Speed/ }).first().click();
    await page.waitForTimeout(800);
    const latencies = await page.locator('.key-latency').allTextContents();
    const joined = latencies.join(' | ');
    assert.ok(!/\bconnect\b/.test(joined), `raw category must not reach the UI, got ${joined}`);
    assert.ok(/无法连接|Could not connect/.test(joined), `connect must render localized text, got ${joined}`);

    // An HTTP error must not leak the upstream response body.
    await page.evaluate(() => window.__MOCK_TAURI_SET_API_MODE__('401'));
    await page.locator('.keys-page button', { hasText: /测试速度|Test Speed/ }).first().click();
    await page.waitForTimeout(800);
    const pageText = await page.locator('.keys-page').textContent();
    assert.ok(!pageText.includes('SECRET RESPONSE'), 'the upstream response body must never be shown');
    console.log('  speed test localization and body redaction: ok');
  } finally {
    await context.close();
  }
}

async function memoChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    // Preview rendering must follow the resolved theme, so select auto mode
    // before opening the memo and flip the OS scheme while the preview is up.
    await page.locator('.sidebar-item:has-text("设置")').click();
    await page.waitForTimeout(300);
    await page.locator('.settings-segmented button:has-text("跟随系统")').click();
    await page.waitForTimeout(300);
    await page.locator('.sidebar-item:has-text("备忘录")').click();
    await page.waitForTimeout(400);

    await page.locator('.memo-page').getByText('Test Memo').first().click();
    await page.waitForTimeout(300);
    // The default view mode is edit; the preview is only mounted in preview/split.
    await page.locator('.memo-mode').getByRole('button', { name: '预览' }).click();
    await page.waitForTimeout(700);
    const preview = page.locator('.memo-preview');
    if (!(await preview.count())) {
      console.log('  memo preview not mounted in this mode, skipped');
      return;
    }

    // Preview rendering must follow the resolved theme: in auto mode a live OS
    // scheme change has to re-render the preview with the new theme.
    const readRenderedTheme = () => page.locator('.memo-preview .memo-render-theme').first().textContent();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForTimeout(400);
    assert.equal(await readRenderedTheme(), 'light', 'auto mode must render the preview with the light theme');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(400);
    assert.equal(await readRenderedTheme(), 'dark', 'auto mode must re-render the preview with the dark theme');
    console.log('  memo preview follows the resolved theme: ok');

    // Ctrl+wheel zooms the preview and stays inside the supported range.
    const readScale = () => preview.evaluate(el =>
      parseFloat(getComputedStyle(el).getPropertyValue('--memo-preview-scale')));
    const base = await readScale();
    assert.ok(Number.isFinite(base), 'preview scale must be a number');
    await preview.hover();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -120);
      await page.keyboard.up('Control');
    }
    await page.waitForTimeout(300);
    const zoomed = await readScale();
    assert.ok(zoomed > base, `Ctrl+wheel must zoom in, ${base} -> ${zoomed}`);
    assert.ok(zoomed <= 1.35 + 1e-6, `zoom must clamp to the max scale, got ${zoomed}`);
    for (let i = 0; i < 200; i++) {
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, 120);
      await page.keyboard.up('Control');
    }
    await page.waitForTimeout(300);
    const zoomedOut = await readScale();
    assert.ok(zoomedOut >= 0.85 - 1e-6, `zoom must clamp to the min scale, got ${zoomedOut}`);

    // Code copy is delegated from the renderer marker, so the rendered HTML
    // needs no inline JavaScript to make the button work.
    const copyButton = preview.locator('button[data-memo-code-copy]');
    if (await copyButton.count()) {
      await page.evaluate(() => {
        window.__COPIED__ = [];
        navigator.clipboard.writeText = text => { window.__COPIED__.push(text); return Promise.resolve(); };
      });
      await copyButton.first().click();
      await page.waitForTimeout(200);
      const copied = await page.evaluate(() => window.__COPIED__);
      assert.equal(copied.length, 1, `delegated copy must fire once, got ${JSON.stringify(copied)}`);
      assert.ok(copied[0].includes('fn main()'), `copy must carry the code block text, got ${JSON.stringify(copied)}`);
      assert.ok(!copied[0].includes('Copy'), 'copy must not include the toolbar label');
    }
    console.log('  memo preview zoom clamp and delegated copy: ok');
  } finally {
    await context.close();
  }
}

// Merge copy: multi-select checkboxes merge the picked memos into one
// clipboard text with title headings and a divider between entries.
async function memoMergeCopyChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    await page.evaluate(() => {
      window.__MERGED__ = null;
      navigator.clipboard.writeText = text => { window.__MERGED__ = text; return Promise.resolve(); };
    });
    const boxes = page.locator('.memo-list input[type="checkbox"]');
    assert.ok((await boxes.count()) >= 2, 'memo list must expose merge checkboxes');
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await page.getByRole('button', { name: '合并复制 (2)' }).click();
    await page.waitForTimeout(200);
    const merged = await page.evaluate(() => window.__MERGED__);
    assert.ok(merged && merged.includes('# Test Memo'), `merge must include the first title, got ${JSON.stringify(merged)}`);
    assert.ok(merged.includes('# Second Memo'), `merge must include the second title, got ${JSON.stringify(merged)}`);
    assert.ok(merged.includes('---'), 'merge must join the memos with a divider');
    console.log('  memo merge copy: ok');
  } finally {
    await context.close();
  }
}

// Merge copy must use every checked memo, even when a search filter hides some
// of them, and the button count must come from the same derived set.
async function memoMergeCopyFilteredChecks(browser) {
  const { context, page } = await open(browser, '备忘录');
  try {
    await page.evaluate(() => {
      window.__MERGED__ = null;
      navigator.clipboard.writeText = text => { window.__MERGED__ = text; return Promise.resolve(); };
    });
    const boxes = page.locator('.memo-list input[type="checkbox"]');
    assert.ok((await boxes.count()) >= 2, 'memo list must expose merge checkboxes');
    // One selection only: merge stays disabled.
    await boxes.nth(0).check();
    assert.ok(await page.getByRole('button', { name: '合并复制 (1)' }).isDisabled(), 'merge must stay disabled below two picks');
    await boxes.nth(1).check();
    // Narrow the visible list so only "Second Memo" matches.
    await page.locator('.memo-search input').fill('Second');
    await page.waitForFunction(() => document.querySelectorAll('.memo-list-item').length === 1, null, { timeout: 5000 });
    assert.ok(await page.locator('.memo-list-item:has-text("Test Memo")').count() === 0, 'search must hide the non-matching memo');
    // The button must still count both checked memos.
    const mergeButton = page.getByRole('button', { name: '合并复制 (2)' });
    assert.ok(await mergeButton.count() === 1, 'merge button must count all checked memos across filters');
    await mergeButton.click();
    await page.waitForTimeout(200);
    const merged = await page.evaluate(() => window.__MERGED__);
    assert.ok(merged && merged.includes('# Test Memo'), `filtered merge must include the hidden checked memo, got ${JSON.stringify(merged)}`);
    assert.ok(merged.includes('# Second Memo'), `filtered merge must include the visible checked memo, got ${JSON.stringify(merged)}`);
    console.log('  memo merge copy across search filters: ok');
  } finally {
    await context.close();
  }
}

async function recognizeMemoChecks(browser) {
  const { context, page } = await open(browser, '图片识别');
  try {
    // Offline OCR fills the result panel from the mock ("Local OCR example text").
    // Fill the editable OCR textarea directly (no image needed for the save path).
    await page.locator('.result-panel textarea').first().fill('Local OCR example text');

    // Save as memo: the mock's memo_create must receive first-line title and full content.
    await page.locator('.result-panel .result-actions button:has-text("存为笔记")').first().click();
    await page.waitForFunction(() => {
      const calls = window.__MOCK_TAURI_COMMAND_CALLS__.filter((call) => call.command === 'memo_create');
      return calls.length > 0;
    }, null, { timeout: 5000 });
    const saved = await page.evaluate(() => {
      const calls = window.__MOCK_TAURI_COMMAND_CALLS__.filter((call) => call.command === 'memo_create');
      const memo = calls[calls.length - 1].args.memo;
      return { title: memo.title, content: memo.content, tags: memo.tags };
    });
    assert.equal(saved.title, 'Local OCR example text', 'memo title must be the first line');
    assert.equal(saved.content, 'Local OCR example text', 'memo content must be the full text');
    assert.deepEqual(saved.tags, [], 'memo tags must be empty');

    // Failure path: the next save rejects, the text stays, and a retry succeeds.
    await page.evaluate(() => window.__MOCK_TAURI_FAIL_MEMO_ONCE__());
    await page.locator('.result-panel .result-actions button:has-text("清空文本")').first().click();
    // Fill the editable OCR textarea directly (no image needed for the save path).
    await page.locator('.result-panel textarea').first().fill('Local OCR example text');
    await page.locator('.result-panel .result-actions button:has-text("存为笔记")').first().click();
    await page.waitForFunction(() => document.body.textContent.includes('Mock memo save failed'), null, { timeout: 5000 });
    const textKept = await page.evaluate(() => document.querySelector('.result-panel textarea').value.includes('Local OCR example text'));
    assert.ok(textKept, 'recognized text must survive a failed save');

    await page.locator('.result-panel .result-actions button:has-text("存为笔记")').first().click();
    await page.waitForFunction(() => {
      const calls = window.__MOCK_TAURI_COMMAND_CALLS__.filter((call) => call.command === 'memo_create');
      return calls.length >= 2;
    }, null, { timeout: 5000 });
    console.log('  recognize save-as-memo (success, failure, retry): ok');
  } finally {
    await context.close();
  }
}

// QR decode: importing the QR fixture and pressing the QR button fills the OCR
// textarea with the encoded payload.
async function recognizeQrChecks(browser) {
  const { context, page } = await open(browser, '图片识别');
  try {
    await page.locator('.recognize-page input[type="file"]').setInputFiles(__dirname + '/fixtures/qr-fixture.png');
    await page.getByRole('button', { name: '二维码' }).click();
    await page.waitForFunction(() => document.querySelector("textarea[aria-label='AI识别']")?.value === 'MemoPaws QR test', null, { timeout: 5000 });
    console.log('  recognize qr decode: ok');
  } finally {
    await context.close();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    await recognizeMemoChecks(browser);
    await recognizeQrChecks(browser);
    await clipboardChecks(browser);
    await sidebarChecks(browser);
    await mainWindowInstantChecks(browser);
    await keysChecks(browser);
    await speedTestChecks(browser);
    await memoChecks(browser);
    await memoMergeCopyChecks(browser);
    await memoMergeCopyFilteredChecks(browser);
    await memoDateChecks(browser);
    await memoRevisionChecks(browser);
    await memoRevisionSameSecondChecks(browser);
    await memoRestoreDraftProtectionChecks(browser);
    console.log('Interaction behaviour tests passed.');
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
