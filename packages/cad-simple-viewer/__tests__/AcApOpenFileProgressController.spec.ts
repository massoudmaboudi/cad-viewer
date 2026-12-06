// @ts-nocheck
const mockProgressInstances: Array<{
  hide: jest.Mock
  show: jest.Mock
  setMessage: jest.Mock
}> = []

const mockEventBusEmit = jest.fn()
const mockYieldForPaint = jest.fn(() => Promise.resolve())

jest.mock('@mlightcad/data-model', () => ({
  ...jest.requireActual('@mlightcad/data-model'),
  accmYieldForPaint: mockYieldForPaint
}))

jest.mock('../src/app/AcApProgress', () => ({
  AcApProgress: jest.fn().mockImplementation(() => {
    const instance = {
      hide: jest.fn(),
      show: jest.fn(),
      setMessage: jest.fn(),
      setHost: jest.fn(),
      setOverlayColor: jest.fn(),
      setPointerEventsBlocked: jest.fn()
    }
    mockProgressInstances.push(instance)
    return instance
  })
}))

jest.mock('../src/editor', () => ({
  eventBus: {
    emit: mockEventBusEmit
  }
}))

jest.mock('../src/i18n', () => ({
  AcApI18n: {
    t: jest.fn((key: string) => key)
  }
}))

import { AcApOpenFileProgressController } from '../src/app/AcApOpenFileProgressController'
import { AcApProgress } from '../src/app/AcApProgress'

describe('AcApOpenFileProgressController branding', () => {
  beforeEach(() => {
    mockProgressInstances.length = 0
    jest.mocked(AcApProgress).mockClear()
  })

  it.each([
    ['default', undefined, true],
    ['disabled', false, false],
    ['enabled', true, true]
  ] as const)(
    'passes %s showBrand through to AcApProgress',
    (_description, showBrand, expected) => {
      if (showBrand === undefined) {
        new AcApOpenFileProgressController({} as HTMLElement)
      } else {
        new AcApOpenFileProgressController({} as HTMLElement, showBrand)
      }

      expect(AcApProgress).toHaveBeenCalledWith(
        expect.objectContaining({ showBrand: expected })
      )
    }
  )
})

describe('AcApOpenFileProgressController', () => {
  let controller: AcApOpenFileProgressController
  let progress: {
    hide: jest.Mock
    show: jest.Mock
    setMessage: jest.Mock
    setPointerEventsBlocked: jest.Mock
  }

  beforeEach(() => {
    mockProgressInstances.length = 0
    mockEventBusEmit.mockClear()
    mockYieldForPaint.mockClear()
    controller = new AcApOpenFileProgressController({} as HTMLElement)
    progress = mockProgressInstances[0]
    progress.hide.mockClear()
    progress.show.mockClear()
    progress.setMessage.mockClear()
    progress.setPointerEventsBlocked.mockClear()
  })

  it('reports actual visibility changes with their open operation', async () => {
    const database = {}
    const onVisibility = jest.fn()
    controller.setOnVisibilityChanged(onVisibility)
    controller.reset(database)
    await controller.beginOpen(database)
    expect(onVisibility).toHaveBeenLastCalledWith({
      database,
      operationId: 1,
      visible: true,
      transition: 'shown'
    })

    controller.handle({
      database,
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })
    controller.handle({
      database,
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'END'
    })
    expect(onVisibility).toHaveBeenCalledTimes(2)
    expect(onVisibility).toHaveBeenLastCalledWith({
      database,
      operationId: 1,
      visible: false,
      transition: 'hidden'
    })
  })

  it('associates a continuous overlay with the next open and reports errors as hidden, not ready', async () => {
    const first = {}
    const second = {}
    const onVisibility = jest.fn()
    controller.setOnVisibilityChanged(onVisibility)
    controller.reset(first)
    await controller.beginOpen(first)
    controller.reset(second)
    await controller.beginOpen(second)
    expect(onVisibility).toHaveBeenLastCalledWith({
      database: second,
      operationId: 2,
      visible: true,
      transition: 'continued'
    })

    controller.handle({
      database: first,
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'ERROR'
    })
    expect(onVisibility).toHaveBeenCalledTimes(2)

    controller.handle({
      database: second,
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'ERROR'
    })
    expect(onVisibility).toHaveBeenLastCalledWith({
      database: second,
      operationId: 2,
      visible: false,
      transition: 'hidden'
    })
    expect(onVisibility).toHaveBeenCalledTimes(3)
  })

  it('hides the progressive overlay at conversion end without a scene-idle wait', async () => {
    const database = {}
    const onVisibility = jest.fn()
    controller.setOnVisibilityChanged(onVisibility)
    controller.setSceneBusyGate(() => true)
    controller.setSeeThroughOverlay(true)
    controller.reset(database)
    await controller.beginOpen(database)
    controller.handle({
      database,
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })
    expect(onVisibility).toHaveBeenLastCalledWith({
      database,
      operationId: 1,
      visible: false,
      transition: 'hidden'
    })
  })

  it('reports hiding only after the non-progressive scene gate clears', async () => {
    jest.useFakeTimers()
    try {
      const database = {}
      let busy = true
      const onVisibility = jest.fn()
      controller.setOnVisibilityChanged(onVisibility)
      controller.setSceneBusyGate(() => busy)
      controller.reset(database)
      await controller.beginOpen(database)
      controller.handle({
        database,
        percentage: 100,
        stage: 'CONVERSION',
        subStage: 'END',
        subStageStatus: 'END'
      })
      jest.advanceTimersByTime(200)
      expect(onVisibility).toHaveBeenCalledTimes(1)
      busy = false
      jest.advanceTimersByTime(100)
      expect(onVisibility).toHaveBeenLastCalledWith(
        expect.objectContaining({ visible: false, transition: 'hidden' })
      )
    } finally {
      jest.useRealTimers()
    }
  })

  it('emits normalized monotonic open-file progress', () => {
    const database = {}

    const first = controller.handle({
      database,
      percentage: 40,
      stage: 'FETCH_FILE',
      subStageStatus: 'IN-PROGRESS'
    })
    const second = controller.handle({
      database,
      percentage: 30,
      stage: 'FETCH_FILE',
      subStageStatus: 'IN-PROGRESS'
    })

    expect(first.percentage).toBe(40)
    expect(second.percentage).toBe(40)
    expect(mockEventBusEmit).toHaveBeenLastCalledWith(
      'open-file-progress',
      second
    )
    expect(progress.show).toHaveBeenCalled()
  })

  it('resets peak percentage when moving from FETCH_FILE to CONVERSION', () => {
    const database = {}

    controller.handle({
      database,
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'END'
    })
    // Leading FETCH_FILE END must not hide — convert is about to start.
    expect(progress.hide).not.toHaveBeenCalled()

    const next = controller.handle({
      database,
      percentage: 5,
      stage: 'CONVERSION',
      subStage: 'PARSE',
      subStageStatus: 'START'
    })

    expect(next.percentage).toBe(5)
    expect(progress.hide).not.toHaveBeenCalled()
  })

  it('does not flash the overlay between leading FETCH_FILE END and CONVERSION', () => {
    const database = {}

    controller.handle({
      database,
      percentage: 10,
      stage: 'FETCH_FILE',
      subStageStatus: 'IN-PROGRESS'
    })
    controller.handle({
      database,
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'END'
    })
    controller.handle({
      database,
      percentage: 5,
      stage: 'CONVERSION',
      subStage: 'PARSE',
      subStageStatus: 'START'
    })

    expect(progress.hide).not.toHaveBeenCalled()
    expect(progress.show).toHaveBeenCalled()
  })

  it('hides the overlay when open-file progress completes', () => {
    controller.handle({
      database: {},
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })

    expect(progress.hide).toHaveBeenCalledTimes(1)
  })

  it('hides on trailing FETCH_FILE END after conversion has ended', () => {
    controller.handle({
      database: {},
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })
    progress.hide.mockClear()

    controller.handle({
      database: {},
      percentage: 100,
      stage: 'FETCH_FILE',
      subStageStatus: 'END'
    })

    expect(progress.hide).toHaveBeenCalledTimes(1)
  })

  it('reset clears tracked progress state', () => {
    const database = {}

    controller.handle({
      database,
      percentage: 50,
      stage: 'FETCH_FILE',
      subStageStatus: 'IN-PROGRESS'
    })
    controller.reset()

    const next = controller.handle({
      database,
      percentage: 20,
      stage: 'FETCH_FILE',
      subStageStatus: 'IN-PROGRESS'
    })

    expect(next.percentage).toBe(20)
  })

  it('beginOpen shows the overlay and yields for paint', async () => {
    await controller.beginOpen({})

    expect(progress.show).toHaveBeenCalled()
    expect(mockYieldForPaint).toHaveBeenCalled()
    expect(mockEventBusEmit).toHaveBeenCalledWith(
      'open-file-progress',
      expect.objectContaining({
        percentage: 0,
        stage: 'CONVERSION',
        subStage: 'START',
        subStageStatus: 'START'
      })
    )
  })

  it('dedupes overlay show/setMessage while still emitting every progress event', () => {
    const database = {}

    controller.handle({
      database,
      percentage: 20,
      stage: 'CONVERSION',
      subStage: 'ENTITY',
      subStageStatus: 'START'
    })
    controller.handle({
      database,
      percentage: 40,
      stage: 'CONVERSION',
      subStage: 'ENTITY',
      subStageStatus: 'IN-PROGRESS'
    })
    controller.handle({
      database,
      percentage: 60,
      stage: 'CONVERSION',
      subStage: 'ENTITY',
      subStageStatus: 'IN-PROGRESS'
    })

    expect(progress.show).toHaveBeenCalledTimes(1)
    expect(progress.setMessage).toHaveBeenCalledTimes(1)
    expect(progress.setMessage).toHaveBeenCalledWith('main.progress.entity')
    expect(mockEventBusEmit).toHaveBeenCalledTimes(3)
  })

  it('updates overlay message when the conversion sub-stage changes', () => {
    const database = {}

    controller.handle({
      database,
      percentage: 5,
      stage: 'CONVERSION',
      subStage: 'PARSE',
      subStageStatus: 'IN-PROGRESS'
    })
    controller.handle({
      database,
      percentage: 15,
      stage: 'CONVERSION',
      subStage: 'STYLE',
      subStageStatus: 'START'
    })

    expect(progress.setMessage).toHaveBeenNthCalledWith(1, 'main.progress.parse')
    expect(progress.setMessage).toHaveBeenNthCalledWith(2, 'main.progress.style')
    expect(progress.show).toHaveBeenCalledTimes(1)
  })

  it('holds Rendering drawing ... until the busy gate is idle for two polls', () => {
    jest.useFakeTimers()
    let busy = true
    controller.setSceneBusyGate(() => busy)

    controller.handle({
      database: {},
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })

    expect(progress.hide).not.toHaveBeenCalled()
    expect(progress.setMessage).toHaveBeenCalledWith('main.progress.rendering')

    jest.advanceTimersByTime(50)
    expect(progress.hide).not.toHaveBeenCalled()

    busy = false
    jest.advanceTimersByTime(50)
    expect(progress.hide).not.toHaveBeenCalled()

    jest.advanceTimersByTime(50)
    expect(progress.hide).toHaveBeenCalledTimes(1)

    jest.useRealTimers()
  })

  it('progressive: keeps overlay through ENTITY, hides at CONVERSION END', () => {
    const onHidden = jest.fn()
    controller.setOnHidden(onHidden)
    controller.setSeeThroughOverlay(true)
    controller.setSceneBusyGate(() => true)

    controller.handle({
      database: {},
      percentage: 5,
      stage: 'CONVERSION',
      subStage: 'PARSE',
      subStageStatus: 'IN-PROGRESS'
    })
    expect(progress.show).toHaveBeenCalled()
    expect(progress.setPointerEventsBlocked).toHaveBeenCalledWith(true)

    controller.handle({
      database: {},
      percentage: 40,
      stage: 'CONVERSION',
      subStage: 'ENTITY',
      subStageStatus: 'IN-PROGRESS'
    })
    expect(progress.hide).not.toHaveBeenCalled()
    expect(progress.setMessage).toHaveBeenCalledWith('main.progress.entity')
    expect(onHidden).not.toHaveBeenCalled()

    controller.handle({
      database: {},
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })
    expect(progress.hide).toHaveBeenCalledTimes(1)
    expect(onHidden).toHaveBeenCalledTimes(1)
    expect(progress.setMessage).not.toHaveBeenCalledWith(
      'main.progress.rendering'
    )
  })

  it('resets the idle streak if the busy gate becomes busy again', () => {
    jest.useFakeTimers()
    let busy = true
    controller.setSceneBusyGate(() => busy)

    controller.handle({
      database: {},
      percentage: 100,
      stage: 'CONVERSION',
      subStage: 'END',
      subStageStatus: 'END'
    })

    busy = false
    jest.advanceTimersByTime(50)
    expect(progress.hide).not.toHaveBeenCalled()

    busy = true
    jest.advanceTimersByTime(50)
    expect(progress.hide).not.toHaveBeenCalled()

    busy = false
    jest.advanceTimersByTime(50)
    expect(progress.hide).not.toHaveBeenCalled()

    jest.advanceTimersByTime(50)
    expect(progress.hide).toHaveBeenCalledTimes(1)

    jest.useRealTimers()
  })
})
