import { Range, Select } from 'https://esm.sh/@trenaryja/ui'
import { cn } from 'https://esm.sh/@trenaryja/ui/utils'
import { parseAsFloat, useQueryState, useQueryStates } from 'https://esm.sh/nuqs'
import React, { Fragment, useEffect, useEffectEvent, useRef, useState } from 'https://esm.sh/react'
import { LuArrowLeftRight, LuPause, LuPlay, LuRotateCcw } from 'https://esm.sh/react-icons/lu'
import * as R from 'https://esm.sh/remeda'
import { type ProjectionDiagnosis, diagnoseProjection } from './components/GeoMap/GeoMap.diagnose'
import {
	type InterpolationStrategyKey,
	type PreparedBlend,
	STRATEGY_KEYS,
	strategyOf,
} from './components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, type ProjectionFamily } from './components/GeoMap/GeoMap.projections'
import { DraggableMap, Failures, svgPath } from './DraggableMap'
import { ProjectionCombobox } from './ProjectionCombobox'
import { Header, SETUP, StrategyPicker } from './setup'
import { HEIGHT, LAND, LAYERS, SPHERE, VIEW, WIDTH, drawOnStage, pairOf } from './stage'
import { DEGREES, type RotationAngles } from './utils/rotation.utils'
import { eachFrame, smoothstep, timed, unsmoothstep } from './utils/timing.utils'

const TRANSITION_MS = 2400
/** How long autoplay rests on each end when asked to, so an arrival reads before the blend leaves it */
const HOLD_MS = 400
const SURVEY_T = 0.5
/** Main-thread time a survey slice takes before yielding, so drags and the slider stay live while it fills */
const SLICE_MS = 30

// TODO: on the port to @trenaryja/ui, drive t from playManim's clock (Manim.player.ts), split out so Manim and this share one
/** Plays t back and forth with eased ends; `phaseRef` runs 0 → 2, out and back; `hold` rests `HOLD_MS` on each end it reaches */
const usePlayback = (playing: boolean, hold: boolean, t: number, setT: (t: number) => unknown) => {
	const phaseRef = useRef(0)
	const resume = useEffectEvent(() => (phaseRef.current < 1 ? unsmoothstep(t) : 2 - unsmoothstep(t)))
	useEffect(() => {
		if (!playing) return
		phaseRef.current = resume()
		let last: number | undefined
		let restUntil = 0
		return eachFrame((time) => {
			const next = phaseRef.current + (time - (last ?? time)) / TRANSITION_MS
			last = time
			if (time >= restUntil) {
				const end = next >= 2 ? 0 : phaseRef.current < 1 && next >= 1 ? 1 : undefined
				if (hold && end !== undefined) restUntil = time + HOLD_MS
				phaseRef.current = hold ? (end ?? next) : next % 2
				setT(smoothstep(phaseRef.current < 1 ? phaseRef.current : 2 - phaseRef.current))
			}
			return true
		})
	}, [playing, hold, setT])
}

const Health = ({ diagnosis }: { diagnosis: ProjectionDiagnosis }) => (
	<span className='font-mono text-xs tabular-nums'>
		<span className={diagnosis.folds.length ? 'text-error' : ''}>{diagnosis.folds.length} folded</span> ·{' '}
		<span className={diagnosis.overlaps.length ? 'text-info' : ''}>{diagnosis.overlaps.length} overlapping</span> ·{' '}
		<span className={diagnosis.tears.length ? 'text-warning' : ''}>{diagnosis.tears.length} tears</span> ·{' '}
		{Math.round(diagnosis.coverage * 100)}% of the sphere clean
	</span>
)

type StrategyProps = {
	pair: ReturnType<typeof pairOf>
	strategyKey: InterpolationStrategyKey
	t: number
	view: RotationAngles
	diagnose: boolean
	onView: (view: RotationAngles) => void
}

/** One strategy's frame of the shared blend, with its notes, its health and what the frame took to build and draw */
const StrategyFrame = (props: StrategyProps & { draw: PreparedBlend }) => {
	const { pair, t, view, draw } = props
	const strategy = strategyOf(props.strategyKey)
	const frame = timed(() => {
		const { notes, projection } = draw(t, view)
		return { notes, projection, drawing: drawOnStage(projection, LAYERS) }
	})
	const { notes, projection, drawing } = frame.value
	// Costs about what drawing the frame does, so during play it would halve the frame rate
	const diagnosis = props.diagnose ? diagnoseProjection(projection) : undefined

	return (
		<figure className='flex flex-col gap-2 text-sm'>
			<DraggableMap
				drawing={drawing}
				view={view}
				degreesPerPixel={DEGREES / projection.scale()}
				diagnosis={diagnosis}
				label={`${pair.from.name} blended ${Math.round(t * 100)}% toward ${pair.to.name} by ${strategy.label}`}
				onView={props.onView}
			/>
			<figcaption className='flex flex-col gap-1'>
				<p>
					<strong>{strategy.label}</strong>
					{notes.map((note) => ` · ${note}`)} ·{' '}
					<span className='font-mono tabular-nums'>{Math.round(frame.ms)} ms</span> a frame
				</p>
				{diagnosis && <Health diagnosis={diagnosis} />}
				<p className='opacity-70'>{strategy.blurb}</p>
			</figcaption>
		</figure>
	)
}

/** Prepares in a memo scope keyed on strategy and pair alone: beside `draw(t, view)` the compiler merged it into the frame's, re-reading the hold on every t */
const StrategyView = (props: StrategyProps) => (
	<StrategyFrame {...props} draw={strategyOf(props.strategyKey).prepare(props.pair)} />
)

/** Every target for one start at the blend's midpoint, drawn a slice at a time */
const Survey = (props: {
	fromName: string
	viaName: string
	strategyKey: InterpolationStrategyKey
	view: RotationAngles
	onPick: (name: string) => void
}) => {
	const { fromName, viaName, strategyKey, view } = props
	type Shot = { name: string; family: ProjectionFamily; sphere: string; land: string; diagnosis: ProjectionDiagnosis }
	const [shots, setShots] = useState<Shot[]>([])
	/** Each target's blend for one start, via and strategy, so turning the view redraws cards without reading their edges again */
	const preparedRef = useRef<{ setup: string; blends: Map<string, PreparedBlend> }>(null)
	useEffect(() => {
		const setup = [strategyKey, fromName, viaName].join('|')
		if (preparedRef.current?.setup !== setup) preparedRef.current = { setup, blends: new Map() }
		const { blends } = preparedRef.current
		let done = 0
		return eachFrame(() => {
			const deadline = performance.now() + SLICE_MS
			const slice: Shot[] = []
			for (const { name, family } of PROJECTION_CATALOG.slice(done)) {
				if (performance.now() > deadline) break
				const blend = blends.getOrInsertComputed(name, () =>
					strategyOf(strategyKey).prepare(pairOf(fromName, name, viaName)),
				)
				// Held as the stage holds it, or the card draws another map: live edges differed visibly on 76-101 of 104 Orthographic cards for Lune, Turn, Contour, Own and Both
				if (!blend.readUntil(deadline, SURVEY_T)) break
				const { projection } = blend(SURVEY_T, view)
				const drawing = drawOnStage(projection, { sphere: SPHERE, land: LAND }, { precision: 2 })
				const diagnosis = diagnoseProjection(projection)
				slice.push({ name, family, sphere: svgPath(drawing.sphere, 0), land: svgPath(drawing.land, 0), diagnosis })
			}
			const start = done
			setShots((previous) => R.splice(previous, start, slice.length, slice))
			done += slice.length
			return done < PROJECTION_CATALOG.length
		})
	}, [fromName, viaName, strategyKey, view])

	return (
		<section className='grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4'>
			{shots.map((shot, i) => (
				<Fragment key={shot.name}>
					{shot.family !== shots[i - 1]?.family && <h2 className='col-span-full font-bold'>{shot.family}</h2>}
					<button type='button' className='card card-border card-sm text-left' onClick={() => props.onPick(shot.name)}>
						<svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className='lab-map' role='img' aria-label={shot.name}>
							<path className='sphere' d={shot.sphere} />
							<path className='land' d={shot.land} />
							<Failures diagnosis={shot.diagnosis} />
						</svg>
						<span className='card-body'>
							<span className='font-semibold'>{shot.name}</span>
							<Health diagnosis={shot.diagnosis} />
						</span>
					</button>
				</Fragment>
			))}
		</section>
	)
}

const SetupToggles = ({ playing }: { playing: boolean }) => {
	const [{ failures, survey, contrast }, setSetup] = useQueryStates(SETUP)
	return (
		<section className='flex flex-col gap-1 text-sm'>
			<label className='label'>
				<input
					type='checkbox'
					className='toggle toggle-sm'
					checked={failures}
					onChange={(e) => void setSetup({ failures: e.currentTarget.checked })}
				/>
				Show failures{failures && playing && ', diagnosed once paused'}
			</label>
			<label className='label'>
				<input
					type='checkbox'
					className='toggle toggle-sm'
					checked={survey}
					onChange={(e) => void setSetup({ survey: e.currentTarget.checked })}
				/>
				Survey every target at t = {SURVEY_T}
			</label>
			<label className='label'>
				<input
					type='checkbox'
					className='toggle toggle-sm'
					checked={contrast}
					onChange={(e) => void setSetup({ contrast: e.currentTarget.checked })}
				/>
				Full-contrast ink
			</label>
		</section>
	)
}

const useShownStrategies = () => {
	const [{ strategy, compare }] = useQueryStates(SETUP)
	return R.unique([strategy, compare ?? strategy])
}

/** The pair's pickers, playback and every strategy shown, all driven by the URL */
export const LabBody = ({ autoplay = false }: { autoplay?: boolean }) => {
	const [setup, setSetup] = useQueryStates(SETUP)
	const { from, to, via, strategy, compare, view, failures, survey, hold, contrast } = setup
	const [t, setT] = useQueryState('t', parseAsFloat.withDefault(0))
	const [playing, setPlaying] = useState(autoplay)
	usePlayback(playing, hold, t, setT)
	const pair = pairOf(from, to, via)
	const shown = useShownStrategies()

	return (
		<>
			<div className='flex flex-wrap items-end gap-2'>
				<ProjectionCombobox label='From' value={from} onChange={(name) => void setSetup({ from: name })} />
				<button
					type='button'
					className='btn btn-square btn-ghost'
					aria-label='Swap from and to'
					onClick={() => void setSetup({ from: to, to: from })}
				>
					<LuArrowLeftRight />
				</button>
				<ProjectionCombobox label='To' value={to} onChange={(name) => void setSetup({ to: name })} />
				{shown.some((key) => strategyOf(key).cut === 'via') && (
					<ProjectionCombobox label='Via' value={via} onChange={(name) => void setSetup({ via: name })} />
				)}
				<StrategyPicker />
				<Select
					className='w-fit'
					aria-label='Compare with'
					value={compare ?? ''}
					onChange={(e) => {
						const { value } = e.currentTarget
						void setSetup({ compare: STRATEGY_KEYS.find((key) => key === value) ?? null })
					}}
				>
					<option value=''>No comparison</option>
					{STRATEGY_KEYS.filter((key) => key !== strategy).map((key) => (
						<option key={key} value={key}>
							Compare with {strategyOf(key).label}
						</option>
					))}
				</Select>
			</div>
			<div className='flex items-center gap-3'>
				<button
					type='button'
					className='btn btn-square btn-primary'
					aria-label={playing ? 'Pause' : 'Play'}
					onClick={() => setPlaying(!playing)}
				>
					{playing ? <LuPause /> : <LuPlay />}
				</button>
				<Range
					min={0}
					max={1}
					step={0.001}
					value={t}
					aria-label='Blend'
					onChange={(e) => {
						setPlaying(false)
						void setT(e.currentTarget.valueAsNumber)
					}}
				/>
				<output className='w-16 font-mono tabular-nums'>{t.toFixed(4)}</output>
				<button
					type='button'
					className='btn btn-square btn-ghost'
					title='Reset rotation'
					disabled={R.isDeepEqual(view, VIEW)}
					onClick={() => void setSetup({ view: null })}
				>
					<LuRotateCcw />
				</button>
				<label className='label shrink-0 text-sm'>
					<input
						type='checkbox'
						className='toggle toggle-sm'
						checked={hold}
						onChange={(e) => void setSetup({ hold: e.currentTarget.checked })}
					/>
					Rest at each end
				</label>
			</div>
			<div className={cn('grid gap-4', shown.length > 1 && 'md:grid-cols-2', contrast && 'lab-contrast')}>
				{shown.map((key) => (
					<StrategyView
						key={key}
						pair={pair}
						strategyKey={key}
						t={t}
						view={view}
						diagnose={failures && !playing}
						onView={(next) => void setSetup({ view: next })}
					/>
				))}
			</div>
			<SetupToggles playing={playing} />
			{survey && (
				<Survey
					fromName={from}
					viaName={via}
					strategyKey={strategy}
					view={view}
					onPick={(name) => {
						void setSetup({ to: name })
						setPlaying(false)
						void setT(SURVEY_T)
						scrollTo({ top: 0, behavior: 'smooth' })
					}}
				/>
			)}
		</>
	)
}

export const Lab = () => {
	const shownStrategies = useShownStrategies()
	return (
		<main className={cn('mx-auto flex flex-col gap-4 p-4', shownStrategies.length > 1 ? 'max-w-7xl' : 'max-w-5xl')}>
			<Header />
			<LabBody />
		</main>
	)
}
