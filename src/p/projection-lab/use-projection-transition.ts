import { useLayoutEffect, useState } from 'https://esm.sh/react'
import * as R from 'https://esm.sh/remeda'
import { type InterpolationStrategyKey, strategyOf } from './components/GeoMap/GeoMap.interpolate'
import { VIA, pairOf } from './stage'
import type { RotationAngles } from './utils/rotation.utils'
import { eachFrame } from './utils/timing.utils'

/** A transition's blend, its clip edges read in full as it starts, and what that took */
const transitionOf = (from: string, to: string, strategy: InterpolationStrategyKey) => {
	const start = performance.now()
	const blend = strategyOf(strategy).prepare(pairOf(from, to, VIA))
	blend.readUntil(Infinity)
	const startedAt = performance.now()
	return { from, to, blend, startedAt, prepareMs: startedAt - start }
}
export type ProjectionTransition = ReturnType<typeof transitionOf>

/**
 * Shows `target`, interpolating from whatever is showing each time it changes: the consumer surface interpolateProjection heads for, mocked on today's strategies until it lands in @trenaryja/ui
 * - a target set mid-transition waits for the transition to land, the latest winning: no strategy can start a transition from a hybrid frame yet
 * - `ease` maps elapsed time to t; none by default, since the library adds no timing curve
 */
export const useProjectionTransition = (
	target: string,
	options: { strategy: InterpolationStrategyKey; duration: number; view: RotationAngles; ease?: (t: number) => number },
) => {
	const { strategy, duration, view, ease = R.identity() } = options
	const [transition, setTransition] = useState(() => transitionOf(target, target, strategy))
	const [progress, setProgress] = useState(1)
	const landed = progress === 1
	// Layout, not passive: a passive cleanup can lag past the next frame, whose stale callback then started a second transition from a landing already left
	useLayoutEffect(() => {
		if (landed && target === transition.to) return
		return eachFrame((time) => {
			if (landed) {
				setTransition(transitionOf(transition.to, target, strategy))
				setProgress(0)
				return false
			}
			const next = R.clamp((time - transition.startedAt) / duration, { min: 0, max: 1 })
			setProgress(next)
			return next < 1
		})
	}, [transition, landed, target, strategy, duration])
	return { transition, progress, ...transition.blend(ease(progress), view) }
}
