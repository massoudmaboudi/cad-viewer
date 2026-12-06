import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { AcApDocManager } from '@mlightcad/cad-simple-viewer'
import type { AcDbLine } from '@mlightcad/data-model'
import { expect, type Page, test } from '@playwright/test'

import { uploadFixture } from '../helpers/fileUpload'

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'minimal-line.dxf'
)
const layoutsFixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'find-layouts.dxf'
)

type ViewerWindow = Window & { AcApDocManager: typeof AcApDocManager }

async function viewerState(page: Page) {
  return page.evaluate(() => {
    const manager = (window as ViewerWindow).AcApDocManager.instance
    const view = manager.curView
    const layout = view.activeLayoutView
    let lines = 0
    let arcs = 0
    let firstLine: number[] | undefined
    for (const entity of manager.curDocument.database.tables.blockTable.modelSpace.newIterator()) {
      if (entity.type === 'Arc') arcs++
      if (entity.type === 'Line') {
        lines++
        const line = entity as AcDbLine
        firstLine ??= [
          line.startPoint.x,
          line.startPoint.y,
          line.endPoint.x,
          line.endPoint.y
        ]
      }
    }
    return {
      active: manager.editor.isActive,
      selection: [...view.selectionSet.ids],
      target: layout.orbitTarget.toArray(),
      direction: layout.getViewOrientation().directionFromTarget.toArray(),
      zoom: layout.internalCamera.zoom,
      lines,
      arcs,
      filletrad: manager.curDocument.database.filletrad,
      firstLine,
      layerLocked:
        manager.curDocument.database.tables.layerTable.getAt('0')?.isLocked
    }
  })
}

async function worldToClient(page: Page, x: number, y: number) {
  return page.evaluate(
    ({ x, y }) => {
      const view = (window as ViewerWindow).AcApDocManager.instance.curView
      return view.canvasToViewport(view.worldToScreen({ x, y }))
    },
    { x, y }
  )
}

async function lineMidpoint(page: Page) {
  await page.evaluate(() => {
    const view = (window as ViewerWindow).AcApDocManager.instance.curView
    view.zoomTo({
      getSize: (target: { x: number; y: number }) =>
        Object.assign(target, { x: 100, y: 100 }),
      getCenter: (target: { x: number; y: number }) =>
        Object.assign(target, { x: 50, y: 0 })
    })
  })
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as ViewerWindow).AcApDocManager.instance.curView.pick({
              x: 50,
              y: 0
            }).length
        ),
      { timeout: 30_000 }
    )
    .toBeGreaterThan(0)
  return page.evaluate(() => {
    const view = (window as ViewerWindow).AcApDocManager.instance.curView
    const point = view.worldToScreen({ x: 50, y: 0 })
    const rect = view.canvas.getBoundingClientRect()
    return { x: rect.left + point.x, y: rect.top + point.y }
  })
}

async function openSettings(page: Page) {
  await enterCommand(page, 'options')
  const dialog = page.getByRole('dialog', { name: 'Options' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('tab', { name: 'Mouse bindings' }).click()
  return dialog
}

async function enterCommand(page: Page, command: string) {
  const input = page.locator('input.ml-cli-text')
  await input.fill(command)
  await input.press('Enter')
}

async function startCommand(page: Page, command: string) {
  await enterCommand(page, command)
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(true)
}

async function selectLineByBox(page: Page, checkContextMenu = false) {
  const start = await worldToClient(page, -10, -5)
  const end = await worldToClient(page, 110, 5)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down({ button: 'right' })
  if (checkContextMenu) {
    const suppressed = await page
      .locator('.ml-cad-container canvas')
      .first()
      .evaluate(canvas => {
        const event = new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2
        })
        canvas.dispatchEvent(event)
        return event.defaultPrevented
      })
    expect(suppressed).toBe(true)
  }
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up({ button: 'right' })
}

async function openDrawing(page: Page) {
  let reloaded = false
  const onNavigation = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === page.mainFrame()) reloaded = true
  }
  page.on('framenavigated', onNavigation)
  await uploadFixture(page, fixture)
  const canvas = page.locator('.ml-cad-container canvas').first()
  await expect
    .poll(async () => reloaded || (await canvas.isVisible()), {
      timeout: 90_000
    })
    .toBe(true)
  page.off('framenavigated', onNavigation)
  // Vite can reload after discovering a new dependency during the first open.
  if (reloaded && !(await canvas.isVisible())) {
    await page.goto('/')
    await uploadFixture(page, fixture)
  }
  await expect(canvas).toBeVisible({
    timeout: 60_000
  })
  await page.waitForFunction(
    () =>
      Boolean(
        (window as Window & { AcApDocManager?: typeof AcApDocManager })
          .AcApDocManager?.instance?.curDocument
      ),
    undefined,
    { timeout: 60_000 }
  )
  await expect
    .poll(() => viewerState(page).then(state => state.lines), {
      timeout: 30_000
    })
    .toBe(1)
}

test.setTimeout(180_000)

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await openDrawing(page)
})

test('default navigation keeps wheel zoom and does not confirm an orbit drag', async ({
  page
}) => {
  const point = await lineMidpoint(page)
  await page.mouse.click(point.x, point.y)
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  const removePoint = await worldToClient(page, 25, 0)
  await page.keyboard.down('Shift')
  await page.mouse.click(removePoint.x, removePoint.y)
  await page.keyboard.up('Shift')
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(0)

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.6
  const y = box.y + box.height * 0.65
  const beforePan = await viewerState(page)
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 70, y + 30, { steps: 6 })
  await page.mouse.up({ button: 'middle' })
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforePan.target)

  const beforeZoom = (await viewerState(page)).zoom
  await page.mouse.wheel(0, -250)
  await expect
    .poll(() => viewerState(page).then(state => state.zoom))
    .not.toBe(beforeZoom)

  await page.locator('.ml-orbit-mode-button').click()
  await startCommand(page, 'line')
  const beforeOrbit = (await viewerState(page)).direction
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 80, y - 45, { steps: 8 })
  await page.mouse.up({ button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.direction))
    .not.toEqual(beforeOrbit)
  expect((await viewerState(page)).active).toBe(true)

  await page.mouse.click(x, y, { button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)
})

test('mouse bindings are editable in the Options dialog', async ({ page }) => {
  await enterCommand(page, 'options')
  const dialog = page.getByRole('dialog', { name: 'Options' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('tab', { name: 'Mouse bindings' }).click()
  await dialog
    .locator('[data-mode="2d"][data-action="pan"] select')
    .selectOption('right')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(dialog).toBeHidden()

  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('mlightcad.settings.cad-viewer') ?? '{}')
  )
  expect(saved.mouseBindings['2d'].pan).toBe('right')
})

test('opt-in selection-button drag pans only after the click threshold', async ({
  page
}) => {
  const dialog = await openSettings(page)
  await dialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .check()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(dialog).toBeHidden()

  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('mlightcad.settings.cad-viewer') ?? '{}')
  )
  expect(saved.mouseBindings['2d'].panOnSelectDrag).toBe(true)

  const point = await lineMidpoint(page)
  const beforeClick = (await viewerState(page)).target
  await page.mouse.move(point.x, point.y)
  await page.mouse.down()
  await page.mouse.move(point.x + 1, point.y)
  expect((await viewerState(page)).target).toEqual(beforeClick)
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.7
  const y = box.y + box.height * 0.7
  const beforePan = (await viewerState(page)).target
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 1, y)
  expect((await viewerState(page)).target).toEqual(beforePan)
  await page.mouse.move(x + 2, y)
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforePan)
  await expect(page.locator('.ml-jig-preview-rect')).toHaveCount(0)
  await expect(canvas).toHaveCSS('cursor', 'grab')
  await page.mouse.move(x + 60, y + 25, { steps: 6 })
  await page.mouse.up()
  await expect(canvas).not.toHaveCSS('cursor', 'grab')
  expect((await viewerState(page)).selection).toHaveLength(1)

  const beforeMiddlePan = (await viewerState(page)).target
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 40, y + 20, { steps: 5 })
  await page.mouse.up({ button: 'middle' })
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforeMiddlePan)
  expect((await viewerState(page)).selection).toHaveLength(1)

  const grip = page.locator('.ml-grip-handle').first()
  await expect(grip).toBeVisible()
  const gripBox = await grip.boundingBox()
  if (!gripBox) throw new Error('Grip bounding box is unavailable')
  const beforeGrip = await viewerState(page)
  await page.mouse.move(
    gripBox.x + gripBox.width / 2,
    gripBox.y + gripBox.height / 2
  )
  await page.mouse.down()
  await page.mouse.move(
    gripBox.x + gripBox.width / 2 + 30,
    gripBox.y + gripBox.height / 2 - 20,
    { steps: 6 }
  )
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.firstLine))
    .not.toEqual(beforeGrip.firstLine)
  expect((await viewerState(page)).target).toEqual(beforeGrip.target)
})

test('selection drag panning follows remapped buttons and can be disabled', async ({
  page
}) => {
  const dialog = await openSettings(page)
  await dialog
    .locator('[data-mode="2d"][data-action="select"] select')
    .selectOption('right')
  await dialog
    .locator('[data-mode="2d"][data-action="confirm"] select')
    .selectOption('left')
  await dialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .check()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()

  const point = await lineMidpoint(page)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  const removePoint = await worldToClient(page, 25, 0)
  await page.keyboard.down('Shift')
  await page.mouse.click(removePoint.x, removePoint.y, { button: 'right' })
  await page.keyboard.up('Shift')
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(0)

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.7
  const y = box.y + box.height * 0.7
  const beforePan = (await viewerState(page)).target
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(x + 40, y + 20, { steps: 5 })
  await page.mouse.up({ button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforePan)
  expect((await viewerState(page)).selection).toHaveLength(0)

  const secondDialog = await openSettings(page)
  await secondDialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .uncheck()
  await secondDialog.getByRole('button', { name: 'OK', exact: true }).click()
  const beforeBox = (await viewerState(page)).target
  await selectLineByBox(page)
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  expect((await viewerState(page)).target).toEqual(beforeBox)
})

test('selection drag panning leaves command and 3D selection unchanged', async ({
  page
}) => {
  const dialog = await openSettings(page)
  await dialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .check()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await lineMidpoint(page)

  await startCommand(page, 'erase')
  let start = await worldToClient(page, -10, -5)
  let end = await worldToClient(page, 110, 5)
  const beforeCommandDrag = (await viewerState(page)).target
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  expect((await viewerState(page)).target).toEqual(beforeCommandDrag)
  await page.keyboard.press('Escape')
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)

  await page.locator('.ml-orbit-mode-button').click()
  start = await worldToClient(page, -10, -5)
  end = await worldToClient(page, 110, 5)
  const before3dDrag = (await viewerState(page)).target
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  expect((await viewerState(page)).target).toEqual(before3dDrag)
})

test('selection drag panning keeps Ctrl+drag box selection', async ({
  page
}) => {
  const dialog = await openSettings(page)
  await dialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .check()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await lineMidpoint(page)

  const start = await worldToClient(page, -10, -5)
  const end = await worldToClient(page, 110, 5)
  const beforeBox = (await viewerState(page)).target
  // Ctrl/Cmd keeps additive window/crossing; unmodified drag pans instead.
  await page.keyboard.down('Control')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Control')
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  expect((await viewerState(page)).target).toEqual(beforeBox)
  await expect(page.locator('.ml-jig-preview-rect')).toHaveCount(0)
})

test('selection drag panning survives mode and layout changes', async ({
  page
}) => {
  await page.goto('/')
  await uploadFixture(page, layoutsFixture)
  await expect(page.locator('.ml-layout-tabs-button')).toHaveCount(3, {
    timeout: 60_000
  })
  const dialog = await openSettings(page)
  await dialog
    .getByRole('checkbox', { name: 'Pan when dragging the selection button' })
    .check()
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.7
  const y = box.y + box.height * 0.7
  const beforeChange = (await viewerState(page)).target
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.evaluate(() => {
    const view = (window as ViewerWindow).AcApDocManager.instance.curView
    view.mode = 1
  })
  await page.mouse.move(x + 30, y + 20, { steps: 4 })
  await page.mouse.up()
  expect((await viewerState(page)).target).toEqual(beforeChange)
  await page.evaluate(() => {
    const view = (window as ViewerWindow).AcApDocManager.instance.curView
    view.mode = 0
  })

  for (const name of ['Planta', 'Model']) {
    await page.locator('.ml-layout-tabs-button', { hasText: name }).click()
    const beforePan = (await viewerState(page)).target
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y + 20, { steps: 5 })
    await page.mouse.up()
    await expect
      .poll(() => viewerState(page).then(state => state.target))
      .not.toEqual(beforePan)
  }
})

test('custom 2D bindings work for selection, point input, pan and confirmation', async ({
  page
}) => {
  const dialog = await openSettings(page)
  const row = (action: string) =>
    dialog.locator(`[data-mode="2d"][data-action="${action}"]`)
  await row('select').locator('select').selectOption('right')
  await row('pan').locator('select').selectOption('left')
  await row('confirm').locator('select').selectOption('middle')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(dialog).toBeHidden()

  const point = await lineMidpoint(page)
  await page.mouse.click(point.x, point.y)
  expect((await viewerState(page)).selection).toHaveLength(0)
  await page.mouse.click(point.x, point.y, { button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  const removePoint = await worldToClient(page, 25, 0)
  await page.keyboard.down('Shift')
  await page.mouse.click(removePoint.x, removePoint.y, { button: 'right' })
  await page.keyboard.up('Shift')
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(0)

  await selectLineByBox(page)
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)

  const grip = page.locator('.ml-grip-handle').first()
  await expect(grip).toBeVisible()
  const gripBox = await grip.boundingBox()
  if (!gripBox) throw new Error('Grip bounding box is unavailable')
  const beforeGrip = (await viewerState(page)).firstLine
  await page.mouse.move(
    gripBox.x + gripBox.width / 2,
    gripBox.y + gripBox.height / 2
  )
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(
    gripBox.x + gripBox.width / 2 + 40,
    gripBox.y + gripBox.height / 2 - 25,
    { steps: 6 }
  )
  await page.mouse.up({ button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.firstLine))
    .not.toEqual(beforeGrip)

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.6
  const y = box.y + box.height * 0.65
  const beforePan = (await viewerState(page)).target
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y + 25, { steps: 6 })
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforePan)

  await page.keyboard.press('Escape')
  await startCommand(page, 'line')
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5, {
    button: 'right'
  })
  await expect(page.locator('.ml-cli-prompt')).toContainText(
    'Specify next point'
  )
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5, {
    button: 'right'
  })
  await expect.poll(() => viewerState(page).then(state => state.lines)).toBe(2)
  await page.mouse.click(x, y, { button: 'middle' })
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)

  await page.reload()
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('mlightcad.settings.cad-viewer') ?? '{}')
  )
  expect(saved.mouseBindings['2d'].select).toBe('right')

  await openDrawing(page)
  const reloadedPoint = await lineMidpoint(page)
  await startCommand(page, 'laylck')
  await page.keyboard.down('Control')
  await page.mouse.click(reloadedPoint.x, reloadedPoint.y, { button: 'right' })
  await page.keyboard.up('Control')
  await expect
    .poll(() => viewerState(page).then(state => state.layerLocked))
    .toBe(true)
  await page.mouse.click(x, y, { button: 'middle' })
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)

  await startCommand(page, 'layulk')
  await page.mouse.click(reloadedPoint.x, reloadedPoint.y, { button: 'right' })
  await expect
    .poll(() => viewerState(page).then(state => state.layerLocked))
    .toBe(false)
  await page.mouse.click(x, y, { button: 'middle' })
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)

  await startCommand(page, 'shortcutmenu')
  const input = page.locator('input.ml-cli-text')
  await input.fill('3')
  await input.press('Enter')
  await expect
    .poll(() => viewerState(page).then(state => state.active))
    .toBe(false)
  expect(
    await page.evaluate(() =>
      (window as ViewerWindow).AcApDocManager.instance.editor.inputManager[
        'getShortcutMenuMode'
      ]()
    )
  ).toBe(3)

  await startCommand(page, 'erase')
  await selectLineByBox(page, true)
  await expect
    .poll(() => viewerState(page).then(state => state.selection.length))
    .toBe(1)
  await page.mouse.click(x, y, { button: 'middle' })
  await expect.poll(() => viewerState(page).then(state => state.lines)).toBe(0)
})

for (const shift of [false, true]) {
  test(`custom selection preserves ${shift ? 'Shift-corner' : 'normal radius'} fillet behavior`, async ({
    page
  }) => {
    const dialog = await openSettings(page)
    await dialog
      .locator('[data-mode="2d"][data-action="select"] select')
      .selectOption('right')
    await dialog
      .locator('[data-mode="2d"][data-action="confirm"] select')
      .selectOption('middle')
    await dialog
      .getByRole('checkbox', {
        name: 'Pan when dragging the selection button'
      })
      .check()
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(dialog).toBeHidden()

    await lineMidpoint(page)
    await page.evaluate(() => {
      const view = (window as ViewerWindow).AcApDocManager.instance.curView
      view.zoomTo({
        getSize: (target: { x: number; y: number }) =>
          Object.assign(target, { x: 120, y: 120 }),
        getCenter: (target: { x: number; y: number }) =>
          Object.assign(target, { x: 50, y: 50 })
      })
    })
    const origin = await worldToClient(page, 0, 0)
    const verticalEnd = await worldToClient(page, 0, 100)
    await startCommand(page, 'line')
    await page.mouse.click(origin.x, origin.y, { button: 'right' })
    await expect(page.locator('.ml-cli-prompt')).toContainText(
      'Specify next point'
    )
    await page.mouse.click(verticalEnd.x, verticalEnd.y, { button: 'right' })
    await expect
      .poll(() => viewerState(page).then(state => state.lines))
      .toBe(2)
    await page.mouse.click(verticalEnd.x, verticalEnd.y, { button: 'middle' })
    await expect
      .poll(() => viewerState(page).then(state => state.active))
      .toBe(false)

    await startCommand(page, 'filletrad')
    const input = page.locator('input.ml-cli-text')
    await input.fill('20')
    await input.press('Enter')
    await expect
      .poll(() => viewerState(page).then(state => state.active))
      .toBe(false)
    expect((await viewerState(page)).filletrad).toBe(20)

    const horizontal = await worldToClient(page, 50, 0)
    const vertical = await worldToClient(page, 0, 50)
    await startCommand(page, 'fillet')
    await page.mouse.click(horizontal.x, horizontal.y, { button: 'right' })
    await expect(page.locator('.ml-cli-prompt')).toContainText(
      'Select second object'
    )
    if (shift) await page.keyboard.down('Shift')
    await page.mouse.click(vertical.x, vertical.y, { button: 'right' })
    if (shift) await page.keyboard.up('Shift')
    await expect
      .poll(() => viewerState(page).then(state => state.active))
      .toBe(false)
    await expect
      .poll(() => viewerState(page).then(state => state.arcs))
      .toBe(shift ? 0 : 1)
  })
}

test('custom 3D orbit gesture rotates without changing wheel zoom', async ({
  page
}) => {
  const dialog = await openSettings(page)
  await dialog
    .locator('[data-mode="3d"][data-action="select"] select')
    .selectOption('right')
  await dialog
    .locator('[data-mode="3d"][data-action="orbit"] select')
    .selectOption('left')
  await dialog
    .locator('[data-mode="3d"][data-action="confirm"] select')
    .selectOption('left')
  await dialog.getByRole('button', { name: 'OK', exact: true }).click()
  await expect(dialog).toBeHidden()
  await page.locator('.ml-orbit-mode-button').click()

  const canvas = page.locator('.ml-cad-container canvas').first()
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Canvas bounding box is unavailable')
  const x = box.x + box.width * 0.6
  const y = box.y + box.height * 0.65
  const before = await viewerState(page)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 80, y - 45, { steps: 8 })
  await page.mouse.up()
  await expect
    .poll(() => viewerState(page).then(state => state.direction))
    .not.toEqual(before.direction)

  const beforeShiftPan = (await viewerState(page)).target
  await page.keyboard.down('Shift')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 55, y + 25, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await expect
    .poll(() => viewerState(page).then(state => state.target))
    .not.toEqual(beforeShiftPan)

  const beforeZoom = (await viewerState(page)).zoom
  await page.mouse.wheel(0, -250)
  await expect
    .poll(() => viewerState(page).then(state => state.zoom))
    .not.toBe(beforeZoom)
})

test.describe('touch input', () => {
  test.use({ hasTouch: true })

  test('continues selecting and picking points after mouse remapping', async ({
    page
  }) => {
    const dialog = await openSettings(page)
    const selection = dialog.locator('[data-mode="2d"][data-action="select"]')
    await selection.locator('select').selectOption('right')
    await dialog
      .locator('[data-mode="2d"][data-action="confirm"] select')
      .selectOption('middle')
    await dialog
      .getByRole('checkbox', {
        name: 'Pan when dragging the selection button'
      })
      .check()
    await dialog.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(dialog).toBeHidden()

    const point = await lineMidpoint(page)
    await page.touchscreen.tap(point.x, point.y)
    await expect
      .poll(() => viewerState(page).then(state => state.selection.length))
      .toBe(1)

    await startCommand(page, 'line')
    const tutorial = page.getByRole('dialog', {
      name: 'How to pick points precisely?'
    })
    await expect(async () => {
      if (await tutorial.isVisible()) {
        await tutorial.getByRole('button', { name: 'Got it' }).click()
      }
      await expect(tutorial).toBeHidden({ timeout: 1_500 })
    }).toPass({ timeout: 6_000 })
    const canvas = page.locator('.ml-cad-container canvas').first()
    const box = await canvas.boundingBox()
    if (!box) throw new Error('Canvas bounding box is unavailable')
    await page.touchscreen.tap(
      box.x + box.width * 0.4,
      box.y + box.height * 0.6
    )
    await expect(page.locator('.ml-mobile-cmd-prompt')).toHaveText(
      'Specify next point or'
    )
    await page.touchscreen.tap(
      box.x + box.width * 0.6,
      box.y + box.height * 0.6
    )
    await expect
      .poll(() => viewerState(page).then(state => state.lines))
      .toBe(2)
  })
})
