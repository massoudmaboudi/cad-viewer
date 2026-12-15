/** @jest-environment jsdom */

import {
  acexHtmlReadMouseBindings,
  acexHtmlWriteMouseBindings
} from '../src/AcExHtmlMouseSettings'

jest.mock('../src/AcExHtmlSimpleViewerUi', () => ({
  ...jest.requireActual('../../cad-simple-viewer/src/app/AcApMouseBindings'),
  AcApI18n: { t: (key: string) => key },
  AcUiDialog: class AcUiDialog {},
  AcUiMouseBindingsPanel: class AcUiMouseBindingsPanel {}
}))

const STORAGE_KEY = 'mlcad-html-mouse-bindings'

describe('acexHtmlReadMouseBindings', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('clears corrupt storage before falling back to defaults', () => {
    localStorage.setItem(STORAGE_KEY, '{"2d":{"zoom":"middle"}}')
    const onError = jest.fn()
    const bindings = acexHtmlReadMouseBindings(onError)
    expect(onError).toHaveBeenCalled()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(bindings['2d']).toEqual({
      select: 'left',
      pan: 'middle',
      confirm: 'right'
    })
  })

  it('round-trips valid bindings', () => {
    const value = {
      '2d': { select: 'right', pan: 'left', confirm: 'middle' },
      '3d': {
        select: 'left',
        pan: 'right',
        confirm: 'right',
        orbit: 'middle'
      }
    } as const
    acexHtmlWriteMouseBindings(value)
    expect(acexHtmlReadMouseBindings(jest.fn())).toEqual(value)
  })
})
