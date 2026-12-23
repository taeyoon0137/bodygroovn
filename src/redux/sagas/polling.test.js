import { runSaga, stdChannel } from 'redux-saga'
import { all } from 'redux-saga/effects'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import actions from '../actions/actionTypes'
import annotations from './annotations_sagas'
import preview from './preview_sagas'
import supportedFeatures from './supported_features_sagas'

const host = vi.hoisted(() => ({ poll: vi.fn() }))

vi.mock('../../helpers/AnnotationsBridge', () => ({
	getCurrentLayers: () => {
		host.poll()
		if (host.poll.mock.calls.length > 20) throw new Error('The poll does not pause')
	},
	getAvailableAnnotation: () => [],
}))
vi.mock('../../helpers/SupportedFeaturesBridge', () => ({ getSelectedProperties: host.poll }))
vi.mock('../../helpers/sync/canilottie', () => ({ default: () => ({}) }))
vi.mock('../../helpers/CompositionsProvider', () => ({
	getCompositionTimelinePosition: host.poll,
	setCompositionTimelinePosition: () => {},
}))
vi.mock('../../helpers/osHelper', () => ({ getSimpleSeparator: () => '/' }))
vi.mock('../../helpers/FileBrowser', () => ({ default: () => {} }))
vi.mock('../../helpers/FileLoader', () => ({ default: () => {}, loadArrayBuffer: () => {} }))
vi.mock('../selectors/supported_features_selector', () => ({ default: () => ({ documentedFeatures: {} }) }))
vi.mock('../selectors/preview_lock_timeline_selector', () => ({ default: () => true }))
vi.mock('../selectors/storing_paths_selector', () => ({ default: () => ({}) }))

let channel
let task

function start(sagas) {
	channel = stdChannel()
	task = runSaga({ channel, dispatch: () => {}, getState: () => ({}) }, function* () {
		yield all(sagas)
	})
}

beforeEach(() => {
	vi.useFakeTimers()
	host.poll.mockReset()
	// The host answers later. Stop answering a loop that does not pause, so the test fails instead of hanging.
	host.poll.mockImplementation(async () => {
		if (host.poll.mock.calls.length > 20) await new Promise(() => {})
		return { active: false }
	})
})

afterEach(() => {
	task.cancel()
	vi.useRealTimers()
})

it.each([
	['annotations', annotations, actions.ANNOTATIONS_INITIALIZE, actions.ANNOTATIONS_FINALIZE, 250],
	['supported features', supportedFeatures, actions.SUPPORTED_FEATURES_INITIALIZE, actions.SUPPORTED_FEATURES_FINALIZE, 250],
	['preview timeline', preview, actions.PREVIEW_INITIALIZE, actions.PREVIEW_FINALIZE, 50],
])('waits between %s polls and stops when the view closes', async (_name, sagas, initialize, finalize, interval) => {
	start(sagas)
	channel.put({ type: initialize })
	await vi.advanceTimersByTimeAsync(0)
	expect(host.poll).toHaveBeenCalledTimes(1)

	await vi.advanceTimersByTimeAsync(interval - 1)
	expect(host.poll).toHaveBeenCalledTimes(1)
	await vi.advanceTimersByTimeAsync(1)
	expect(host.poll).toHaveBeenCalledTimes(2)

	channel.put({ type: finalize })
	await vi.advanceTimersByTimeAsync(interval * 4)
	expect(host.poll).toHaveBeenCalledTimes(2)
})

it('pauses the preview timeline poll for a second after playback progress', async () => {
	start(preview)
	channel.put({ type: actions.PREVIEW_INITIALIZE })
	await vi.advanceTimersByTimeAsync(0)
	channel.put({ type: actions.PREVIEW_ANIMATION_PROGRESS, progress: 0.5 })

	await vi.advanceTimersByTimeAsync(999)
	expect(host.poll).toHaveBeenCalledTimes(1)
	await vi.advanceTimersByTimeAsync(1)
	expect(host.poll).toHaveBeenCalledTimes(2)
})
