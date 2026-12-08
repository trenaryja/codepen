import { cn } from 'https://esm.sh/@trenaryja/ui/utils'
import { useQueryStates } from 'https://esm.sh/nuqs'
import React, { useEffect, useState } from 'https://esm.sh/react'
import { LuPause, LuPlay } from 'https://esm.sh/react-icons/lu'
import * as R from 'https://esm.sh/remeda'
import { DraggableMap } from './DraggableMap'
import { Header, NAMES, SETUP, StrategyPicker } from './setup'
import { LAYERS, drawOnStage } from './stage'
import { type ProjectionTransition, useProjectionTransition } from './use-projection-transition'
import { DEGREES } from './utils/rotation.utils'
import { smoothstep, timed } from './utils/timing.utils'

const PERIODS_MS = [1000, 2000] as const
/** Share of each shuffle period spent moving, so each landed projection reads before the next transition leaves it */
const MOVING_SHARE = 0.75

export const Shuffle = () => {
	const [{ strategy, view, contrast }, setSetup] = useQueryStates(SETUP)
	const [period, setPeriod] = useState<(typeof PERIODS_MS)[number]>(2000)
	const [playing, setPlaying] = useState(true)
	const [target, setTarget] = useState('Orthographic')
	const [transitions, setTransitions] = useState<ProjectionTransition[]>([])
	useEffect(() => {
		if (!playing) return
		const timer = setInterval(
			() =>
				setTarget(
					(shown) =>
						R.sample(
							NAMES.filter((name) => name !== shown),
							1,
						)[0] ?? shown,
				),
			period,
		)
		return () => clearInterval(timer)
	}, [playing, period])
	const { transition, projection, notes } = useProjectionTransition(target, {
		strategy,
		view,
		duration: period * MOVING_SHARE,
		ease: smoothstep,
	})
	if (transition.from !== transition.to && transitions[0] !== transition)
		setTransitions([transition, ...transitions].slice(0, 8))
	const frame = timed(() => drawOnStage(projection, LAYERS))

	return (
		<main className='mx-auto flex max-w-5xl flex-col gap-4 p-4'>
			<Header />
			<div className='flex flex-wrap items-center gap-3'>
				<button
					type='button'
					className='btn btn-square btn-primary'
					aria-label={playing ? 'Pause' : 'Play'}
					onClick={() => setPlaying(!playing)}
				>
					{playing ? <LuPause /> : <LuPlay />}
				</button>
				<div className='join'>
					{PERIODS_MS.map((ms) => (
						<input
							key={ms}
							type='radio'
							name='period'
							className='join-item btn'
							aria-label={`Every ${ms / 1000} s`}
							checked={ms === period}
							onChange={() => setPeriod(ms)}
						/>
					))}
				</div>
				<StrategyPicker />
			</div>
			<figure className={cn('flex flex-col gap-2 text-sm', contrast && 'lab-contrast')}>
				<DraggableMap
					drawing={frame.value}
					view={view}
					degreesPerPixel={DEGREES / projection.scale()}
					label={`${transition.from} interpolating to ${transition.to}`}
					onView={(next) => void setSetup({ view: next })}
				/>
				<figcaption>
					<strong>{transition.from}</strong> → <strong>{transition.to}</strong>
					{notes.map((note) => ` · ${note}`)} ·{' '}
					<span className='font-mono tabular-nums'>{Math.round(frame.ms)} ms</span> a frame
				</figcaption>
			</figure>
			<section className='flex flex-col gap-1 text-sm'>
				<h2 className='font-bold'>What each transition took to prepare, newest first</h2>
				<ol className='font-mono text-xs tabular-nums'>
					{transitions.map((x) => (
						<li key={x.startedAt}>
							{Math.round(x.prepareMs)} ms · {x.from} → {x.to}
						</li>
					))}
				</ol>
			</section>
		</main>
	)
}
