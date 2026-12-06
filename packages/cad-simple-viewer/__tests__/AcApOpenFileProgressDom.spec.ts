/** @jest-environment jsdom */

jest.mock('@mlightcad/data-model', () => ({
  accmYieldForPaint: async () => {}
}))
jest.mock('../src/editor', () => ({ eventBus: { emit: jest.fn() } }))
jest.mock('../src/i18n', () => ({ AcApI18n: { t: (key: string) => key } }))

import type { AcDbProgressdEventArgs } from '@mlightcad/data-model'

import { AcApOpenFileProgressController } from '../src/app/AcApOpenFileProgressController'

it('notifies synchronously after the actual overlay display changes', async () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const controller = new AcApOpenFileProgressController(host)
  const overlay = host.querySelector<HTMLElement>('.ml-ccl-overlay')
  expect(overlay).not.toBeNull()
  const transitions: Array<{ transition: string; display: string }> = []
  controller.setOnVisibilityChanged(event => {
    transitions.push({
      transition: event.transition,
      display: overlay!.style.display
    })
  })
  const database = {} as AcDbProgressdEventArgs['database']
  controller.reset(database)
  await controller.beginOpen(database)
  controller.handle({
    database,
    percentage: 100,
    stage: 'CONVERSION',
    subStage: 'END',
    subStageStatus: 'END'
  })
  expect(transitions).toEqual([
    { transition: 'shown', display: 'flex' },
    { transition: 'hidden', display: 'none' }
  ])
  host.remove()
})
