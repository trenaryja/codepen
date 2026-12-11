import type { GeoProjection } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import { inCatalogOrder, type strategyLookup } from '../Board.status'
import { diagnoseProjection } from '../components/GeoMap/GeoMap.diagnose'
import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'
import { STRATEGY_KEYS, strategyOf } from '../components/GeoMap/GeoMap.interpolate'
import { HEIGHT, LAYERS, WIDTH, drawOnStage, pairOf } from '../stage'
import { changedRegion, inkChange, inkOf, landShareOf } from './bench.ink'
import { type Meter, lap } from './bench.meter'
import { meanMotion, trackedPositions } from './bench.motion'
import { outlineRatioOf, solidityOf, spreadOf, topShareOf } from './bench.shape'
import { FAR_PX, type Samples, hausdorff, nearest, sampleDrawing } from './bench.strokes'

/**
 * A jump between frames this wide that bisection does not shrink with their gap in t is a pop (`searchPops`)
 * - not ½ px: even resampled as finely as stage draws, jumps of 0.5-0.7 px stay on the graticule and the rim
 * - measured: six pop-heavy jobs (turn Orthographic → Hammer among them) at 0.05 px resampling
 */
export const POP_PX = 1
/**
 * Ink change, the share of the text color one pixel swings by, at which a pop or an end jump a stroke moved `POP_PX` in counts; under it a stroke pop is a seam, its two sides drawn alike
 * - measured: continuous motion reads 0.0002 over 1e-6 of t, a resample toggle 0.005, a graticule line stepping 1 px about 0.1
 * - by eye: a 6.3 px end shift at 0.046 (Stereographic → Interrupted sinusoidal, both) shows even in the pen's soft palette; nothing fainter checked
 */
export const INK_POP = 0.02
/**
 * Ink change one pixel must swing by to count toward an end's jump, and the one an end jump no stroke moved `POP_PX` in counts at, for end checks run before INK_REGION
 * - by eye, flipped across the end at full contrast: 0.078 (Stereographic → Orthographic, turn) shows, 0.067 (Natural Earth → Collignon polyhedral, via) doesn't
 */
export const INK_SHADING = 0.07
/**
 * Summed ink change of an end's most changed region, its pixels each changed INK_POP or more, at which the jump shows, for end checks run before INK_SHAPE
 * - by eye, flipped across the end at full contrast: Transverse Mercator → Ginzburg IX's equator line, 9.3, shows; specks along Ginzburg IX's pole lines, up to 1.2 over six pairs at peaks of 0.19, don't
 * - the log midpoint of the two
 */
export const INK_REGION = 3.4
/**
 * Summed ink change of an end's most changed region once its fit is lined up with the end's, its pixels each changed INK_SHADING or more, at which the jump shows in playback: the eye sums a change along a line, not one pixel's peak
 * - shows: a line drawn across Ginzburg IX's pole gap (Transverse Mercator → Ginzburg IX, Both), 258
 * - doesn't, judged green in playback: Ginzburg IX → Interrupted Mollweide's cuts opening (Own) 12.8, the antimeridian's graticule line toggling on Ginzburg IX's rim (Sinu-Mollweide → Ginzburg IX, Both turning last) 8.5
 * - the log midpoint of the two
 */
export const INK_SHAPE = 57
/**
 * How far in from each end the end check looks, half a decade apart: a cut can tear across a window of t that misses any one depth
 * - measured: Transverse Mercator → Ginzburg IX (Both) drew Ginzburg IX's pole gap shut only from 3e-8 to 1e-7 in from its end, 258, reading 1.4 at 1e-6
 */
const END_DEPTHS = [1e-6, 3e-7, 1e-7, 3e-8, 1e-8]
/** Whether an end's check shows a jump: its fit rescaling POP_PX or its shape INK_SHAPE; an end checked before `shape`, by its region, and before that by its peak ink */
export const endJumps = (end: { px: number; ink: number; region?: number; fit?: number; shape?: number }) => {
	if (end.shape !== undefined) return (end.fit ?? 0) >= POP_PX || end.shape >= INK_SHAPE
	return end.region === undefined ? end.ink >= (end.px >= POP_PX ? INK_POP : INK_SHADING) : end.region >= INK_REGION
}

/** One unit of bench work: a pair and a strategy, measured at `steps` grid frames with `depth` halvings per pop search */
export const benchJobSchema = z.object({
	from: z.string(),
	to: z.string(),
	strategy: z.enum(STRATEGY_KEYS),
	steps: z.number(),
	depth: z.number(),
	view: z.tuple([z.number(), z.number(), z.number()]),
	via: z.string(),
	/** Width and height in px; the pen's when absent */
	stage: z.tuple([z.number(), z.number()]).optional(),
})
export type BenchJob = z.infer<typeof benchJobSchema>
const frameSchema = z.object({
	t: z.number(),
	folds: z.number(),
	overlaps: z.number(),
	tears: z.number(),
	/** Stage px² the folded, lapping and torn cells draw, which `summarize` weighs; absent from runs before them */
	foldArea: z.number().optional(),
	overlapArea: z.number().optional(),
	tearArea: z.number().optional(),
	coverage: z.number(),
	buildMs: z.number(),
	/** Fit and draw */
	drawMs: z.number(),
	/** Mean px the drawing moved since the previous grid frame */
	motion: z.number().optional(),
	/** Sphere and land runs left open, which SVG fills shut with a chord */
	open: z.number().optional(),
	/** The three measures `bench.shape` reads against the two ends' range; absent from runs before them, and `solidity` and the sizes where nothing finite is drawn */
	shown: z.number().optional(),
	solidity: z.number().optional(),
	sizeBefore: z.number().optional(),
	sizeAfter: z.number().optional(),
	/** The share of the sphere's filled pixels the land fills, and the largest landmass's share of the land runs' summed area; absent from runs before them, and where nothing finite is drawn */
	landShare: z.number().optional(),
	topShare: z.number().optional(),
	/** The natural log of the outline's width over its height; absent from runs before it, and where nothing finite is drawn */
	outlineRatio: z.number().optional(),
})
const popSchema = z.object({
	t: z.number(),
	px: z.number(),
	x: z.number(),
	y: z.number(),
	/** The largest change in ink any pixel sees across it; absent from runs before ink was measured */
	ink: z.number().optional(),
	/** Pixels whose ink changed INK_POP or more across it, the area a person sees change, and the summed ink change of the most changed region of them; absent from runs before them */
	area: z.number().optional(),
	mass: z.number().optional(),
	/** Width in t of the interval the search settled the pop on; absent from runs before the search stopped early */
	width: z.number().optional(),
})
/**
 * One end against the frames END_DEPTHS in from it
 * - `px`: how far the strokes moved whose move changed the ink INK_POP or more; `ink` at `x`, `y`: the most any pixel changed; `region`: what `changedRegion` sums; all at the first depth
 * - `fit`, `shape`: what `shapeChange` reads, the most over the depths
 * - each absent from runs before it
 */
const endSchema = z.object({
	px: z.number(),
	ink: z.number(),
	x: z.number(),
	y: z.number(),
	region: z.number().optional(),
	fit: z.number().optional(),
	shape: z.number().optional(),
})
/** What a worker writes per job, and `run` stamps with its host */
export const benchResultSchema = benchJobSchema.extend({
	host: z.string().optional(),
	ms: z.number(),
	error: z.string().optional(),
	/** None when an end jumped: the job had failed, so the grid was skipped */
	frames: z.array(frameSchema).default([]),
	/** Null while unsearched: no pick on the pair hinged on them */
	pops: z.array(popSchema).nullable().default([]),
	/** Each end against the frames END_DEPTHS in from it, where a fill can pop with no stroke moving */
	ends: z.array(endSchema).default([]),
	/** Reading the strategy's hold over t, once per job; absent from runs before the hold */
	prepareMs: z.number().optional(),
	/** Derived from the other way's run, as `canonical` turns it */
	mirrored: z.boolean().optional(),
})
export type BenchResult = z.infer<typeof benchResultSchema>

/** A frame as the checks read it: its projection and drawing, and what building and drawing it took */
type Framed = {
	t: number
	projection: GeoProjection
	buildMs: number
	drawMs: number
	/** What the stage fit scaled the projection by */
	zoom: number
	drawing: Record<keyof typeof LAYERS, ProjectedRun[]>
}
/** A frame with its strokes sampled */
type Sampled = Framed & { samples: Samples }
/** A frame as the pop search bisects it: its strokes sampled, nothing else drawn */
type Stroked = { t: number; samples: Samples }

/**
 * The ends' frames a pair's jobs have drawn, held by whoever runs the pair
 * - `hits`: the draws a job saved by reading the frame a sibling drew; `meter`: where a profile has each job's work timed
 */
export type EndFrames = { frames: Map<string, Sampled>; hits: number; meter?: Meter }
export const endFrames = (meter?: Meter): EndFrames => ({ frames: new Map(), hits: 0, meter })

/** A job's strategy prepared on its pair, drawing any t as a frame on the job's stage; `ends` shared across a pair's jobs draws the end a turn rests in once for all their cuts */
export const prepareJob = (job: BenchJob, ends: EndFrames = endFrames()) => {
	const { meter } = ends
	const draw = strategyOf(job.strategy).prepare(pairOf(job.from, job.to, job.via))
	// The hold reads on first draw, each of Via's legs on its own; the same draws again cost only their builds
	const timedDraws = () => {
		const start = performance.now()
		for (const t of [0.25, 0.75]) draw(t, job.view)
		return performance.now() - start
	}
	const prepareMs = timedDraws() - timedDraws()
	const size = job.stage ?? [WIDTH, HEIGHT]
	const drawAt = (t: number) => {
		const start = performance.now()
		const { projection } = draw(t, job.view)
		const built = performance.now()
		if (meter) meter.build += built - start
		const unfitted = projection.scale()
		const drawing = drawOnStage(projection, LAYERS, { size })
		if (meter) meter.draw += performance.now() - built
		return {
			t,
			projection,
			buildMs: built - start,
			drawMs: performance.now() - built,
			zoom: projection.scale() / unfitted,
			drawing,
		}
	}
	const sampling = (t: number) => {
		const frame = drawAt(t)
		return { ...frame, samples: lap(meter, 'sample', () => sampleDrawing(frame.drawing, size)) }
	}
	// A turn's rest, the end it holds the globe in (Turn first's start, Turn last's target), is drawn by no cut: its blend notes `turning`, and every cut of that turn draws it alike
	// Every other end's frame is its cut's own, though a cut's ends may match another's: nothing here proves it, so each draws its own
	const { cut, turn } = strategyOf(job.strategy)
	const endKeys = new Map<number, string>()
	const sampledAt = (t: number): Sampled => {
		if (t !== 0 && t !== 1) return sampling(t)
		const key = endKeys.get(t) ?? `${draw(t, job.view).notes.includes('turning') ? 'rest' : cut} ${turn} ${t}`
		endKeys.set(t, key)
		const held = ends.frames.get(key)
		if (held) {
			ends.hits++
			return held
		}
		const drawn = sampling(t)
		ends.frames.set(key, drawn)
		return drawn
	}
	// The pop search reads strokes only: a frame it bisects to skips the borders, the layer most costly to draw and the one only the ink reads
	const strokesAt = (t: number): Stroked => {
		if (t === 0 || t === 1) return sampledAt(t)
		const { borders: _, ...strokes } = LAYERS
		const { projection } = lap(meter, 'build', () => draw(t, job.view))
		const drawing = lap(meter, 'draw', () => drawOnStage(projection, strokes, { size }))
		return { t, samples: lap(meter, 'sample', () => sampleDrawing({ ...drawing, borders: [] }, size)) }
	}
	const buildAt = (t: number) => lap(meter, 'build', () => draw(t, job.view))
	const frameAt = (t: number) => (t === 0 || t === 1 ? sampledAt(t) : drawAt(t))
	return { job, size, prepareMs, frameAt, sampledAt, strokesAt, buildAt, meter }
}
export type Prepared = ReturnType<typeof prepareJob>

/** Px round a sample its stroke's ink reaches: the rim's 1 px half-width and a pixel of antialiasing */
const INK_REACH = 2

/**
 * Two frames' ink change: the most any pixel sees, and round the strokes that moved POP_PX or more, the most there and how far those that changed it INK_POP moved
 * - read apart, a seam opening 20 px under Antarctica's fill, inkless, and the rim's resampling shading 0.05 elsewhere failed Ginzburg IX → Airocean's end
 */
const inkAcross = (
	low: Sampled,
	high: Sampled,
	size: readonly [number, number],
	/** The ink of frames already drawn, when the caller holds some */
	known: ReadonlyMap<Sampled, Float32Array> = new Map(),
) => {
	const inkAt = (frame: Sampled) => known.get(frame) ?? inkOf(frame.drawing, size)
	const [before, after] = [inkAt(low), inkAt(high)]
	const [width, height] = size
	const changeNear = (x: number, y: number) => {
		let most = 0
		for (let row = Math.max(0, Math.floor(y - INK_REACH)); row <= Math.min(height - 1, y + INK_REACH); row++)
			for (let column = Math.max(0, Math.floor(x - INK_REACH)); column <= Math.min(width - 1, x + INK_REACH); column++)
				most = Math.max(most, Math.abs((before[row * width + column] ?? 0) - (after[row * width + column] ?? 0)))
		return most
	}
	const moved = { px: 0, ink: 0 }
	for (const [from, to] of [
		[low.samples, high.samples],
		[high.samples, low.samples],
	] as const)
		for (const [k, x] of from.xs.entries()) {
			const y = from.ys[k] ?? 0
			const px = nearest(to, x, y, POP_PX)
			if (px < POP_PX) continue
			const ink = changeNear(x, y)
			moved.ink = Math.max(moved.ink, ink)
			if (ink >= INK_POP) moved.px = Math.max(moved.px, px)
		}
	let pixels = 0
	for (let i = 0; i < before.length; i++) if (Math.abs((before[i] ?? 0) - (after[i] ?? 0)) >= INK_POP) pixels++
	return { ...inkChange(before, after, size), moved, pixels, region: changedRegion(before, after, size, INK_POP) }
}

/**
 * How `near` differs from `end` once its fit is lined up with the end's: how far the rescale lining them up moves a stage corner, and the summed ink change of the most changed region, its pixels each changed INK_SHADING or more
 * - the ink is read at any fit, so the shape of a 'fit only' jump reads small and a picture change reads 57 or more
 * - lined up: Ginzburg IX → HEALPix's fit rescaled 0.53 px at the corners across its start (Own), region 173 over the whole map, and judged green in playback
 */
const shapeChange = (
	near: Framed,
	{ frame: end, ink: endInk }: { frame: Framed; ink: Float32Array },
	size: readonly [number, number],
) => {
	const ratio = end.projection.scale() / near.projection.scale()
	const [endX, endY] = end.projection.translate()
	const [nearX, nearY] = near.projection.translate()
	/** A stroke point's coordinate `i`, x when even, in the end's fit */
	const linedUp = (value: number, i: number) =>
		i % 2 ? ratio * (value - nearY) + endY : ratio * (value - nearX) + endX
	const [width, height] = size
	const corners = [0, width].flatMap((x) => [0, height].map((y) => Math.hypot(linedUp(x, 0) - x, linedUp(y, 1) - y)))
	const fit = Math.max(...corners)
	// The shape is read even where the fit rescales POP_PX and the end jumps already: it tells a jump of the fit alone from one of the picture
	const lined = R.mapValues(near.drawing, (runs) =>
		runs.map(({ points, closed }) => {
			const moved = new Float64Array(points.length)
			for (let i = 0; i < moved.length; i++) moved[i] = linedUp(points[i] ?? NaN, i)
			return { points: moved, closed }
		}),
	)
	return { fit, shape: changedRegion(endInk, inkOf(lined, size), size, INK_SHADING).mass }
}

/** Each end's jump, then, unless one jumped (or `whole`), the grid frames' diagnoses: all of a job but its pop search; `diagnose` lets a caller time them */
export const surveyJob = (
	{ job, size, prepareMs, frameAt, sampledAt, buildAt, meter }: Prepared,
	whole = false,
	diagnose = diagnoseProjection,
) => {
	const ends = [0, 1].map((end) => {
		const endFrame = sampledAt(end)
		const endInk = lap(meter, 'raster', () => inkOf(endFrame.drawing, size))
		let [moved, region, ink] = [{ px: 0 }, { mass: 0 }, { ink: 0, x: 0, y: 0 }]
		let [fit, shape] = [0, 0]
		let judged = false
		for (const [i, depth] of END_DEPTHS.entries()) {
			const t = Math.abs(end - depth)
			// Once the verdict is settled a frame is still built, as a strategy that throws in it errors the job; it is not fitted, drawn, sampled or inked
			if (judged) {
				buildAt(t)
				continue
			}
			// Only the first depth is compared stroke by stroke, so only it is sampled
			let near: Framed
			if (i === 0) {
				const sampled = sampledAt(t)
				const across = lap(meter, 'raster', () => inkAcross(sampled, endFrame, size, new Map([[endFrame, endInk]])))
				;[moved, region, ink, near] = [across.moved, across.region, R.pick(across, ['ink', 'x', 'y']), sampled]
			} else near = frameAt(t)
			const change = lap(meter, 'raster', () => shapeChange(near, { frame: endFrame, ink: endInk }, size))
			// A NaN reads as no jump and would save as null: a saved job fails here, naming the frame; `whole` (watch) is a view and still shows it
			const unread = [change.fit, change.shape].some((x) => !Number.isFinite(x))
			if (unread && !whole) {
				const { projection } = near
				throw new Error(
					`the ${end ? 'to' : 'from'} end's fit is not a number at t ${t} from it (fit ${change.fit}, shape ${change.shape}): the frame's scale is ${projection.scale()} and translate ${projection.translate().join(',')}`,
				)
			}
			fit = Math.max(fit, change.fit)
			shape = Math.max(shape, change.shape)
			// The verdict reads the most over the depths, so the first depth to show a jump settles it
			judged = !whole && endJumps({ ...ink, px: moved.px, region: region.mass, fit, shape })
		}
		return { ...ink, px: moved.px, region: region.mass, fit, shape }
	})
	// The job has failed already, and over 240 pairs skipping the grid then cut the bench's time by 79%
	if (!whole && ends.some(endJumps)) return { frames: [], pops: [], ends, prepareMs }
	const frames: z.infer<typeof frameSchema>[] = []
	let tracked: number[][] | undefined
	for (const step of R.range(0, job.steps + 1)) {
		const frame = frameAt(step / job.steps)
		const moved = trackedPositions(frame.projection)
		const diagnosis = diagnose(frame.projection)
		const sizeAfter = spreadOf(moved)
		frames.push({
			t: frame.t,
			folds: diagnosis.folds.length,
			overlaps: diagnosis.overlaps.length,
			tears: diagnosis.tears.length,
			foldArea: diagnosis.foldArea,
			overlapArea: diagnosis.overlapArea,
			tearArea: diagnosis.tearArea,
			coverage: diagnosis.coverage,
			shown: diagnosis.shown,
			solidity: solidityOf(frame.drawing.sphere),
			landShare: lap(meter, 'raster', () => landShareOf(frame.drawing, size)),
			topShare: topShareOf(frame.drawing.land),
			outlineRatio: outlineRatioOf(frame.drawing.sphere),
			sizeAfter,
			sizeBefore: sizeAfter === undefined ? undefined : sizeAfter / frame.zoom,
			buildMs: frame.buildMs,
			drawMs: frame.drawMs,
			motion: tracked ? meanMotion(tracked, moved, size) : 0,
			open: R.sumBy([...frame.drawing.sphere, ...frame.drawing.land], (run) =>
				!run.closed && run.points.length > 2 ? 1 : 0,
			),
		})
		tracked = moved
	}
	return { frames, pops: null, ends, prepareMs }
}

/**
 * Consecutive halvings through which a gap must keep `PLATEAU` of the one before to be a jump
 * - motion's gap halves with its interval, but only once the interval is narrow enough for strokes to move linearly: before that it can stand for several halvings (15.0, 15.1, 15.2, 14.9 px, then 12.0, 8.9, 4.9)
 * - measured on the 395 grid intervals of 12 trait classes' strategies at 2 steps, each bisected 20 times, a jump being a gap still POP_PX or more at the 20th (157 of them): at depth 10 this rule called 16 of the 238 motion intervals jumps and missed 33 jumps; a gap kept at 0.75 over two halvings called 189 and missed 31, and a run of 5 called 26 and missed 32
 */
const PLATEAU_RUN = 6
const PLATEAU = 0.9
/** At the depth cap, share of its px a gap must have kept over its last two halvings to be a jump: motion keeps a quarter, a jump all */
const CAP_KEEPS = 0.75
/**
 * Px a gap is projected to keep as its interval shrinks to nothing, under which it is settled as motion before it closes under POP_PX
 * - the projection `2·gap − previous gap` is a jump's px where the motion halves with each halving, and 0 for motion alone; not read where the previous gap is the `FAR_PX` ceiling, which hides how far it was
 */
const MOTION_FLOOR = POP_PX / 2

/**
 * Width in t a pop's ink is read at: motion changes ink by about 0.0002 per 1e-6 of t, so only a width this narrow leaves a seam under INK_POP
 * - measured: Ginzburg IX → HEALPix (Own), a 12 px pop at its start, read 0.05 at 1.5e-6 (a seam) and 0.28 at the 4e-3 the search settled on, which called a pair judged green a pop
 */
const INK_WIDTH = 2e-6

/**
 * Every pop: each grid interval bisected toward its wider half until its gap is settled, a gap moving with its interval shrinking with it where a jump's does not
 * - a pop when the gap is POP_PX or more and stood through `PLATEAU_RUN` halvings at `PLATEAU` of the one before; it records the width in t of the interval it settled on
 * - motion when the gap closes under POP_PX, or its projected floor (`MOTION_FLOOR`) does
 * - `depth` halvings cap the search, and under 2 refuses since the cap rule compares two halvings: a gap then at `CAP_KEEPS` of its px two halvings before is a pop, a gap still shrinking is motion
 */
export const searchPops = ({ job, size, strokesAt, sampledAt, meter }: Prepared) => {
	if (job.depth < 2)
		throw new Error(
			`searchPops: depth ${job.depth} is under 2, where no gap can be told a jump from motion; pass --depth 2 or more`,
		)
	const pops: z.infer<typeof popSchema>[] = []
	let previous: Stroked | undefined
	for (const step of R.range(0, job.steps + 1)) {
		const frame = strokesAt(step / job.steps)
		let [low, high] = [previous, frame]
		previous = frame
		if (!low) continue
		const far = (a: Samples, b: Samples, over?: number) => lap(meter, 'compare', () => hausdorff(a, b, over))
		let gap = far(low.samples, high.samples)
		const gaps = [gap.px]
		let standing = 0
		let settled: 'pop' | 'motion' | undefined
		for (let level = 1; level <= job.depth && !settled; level++) {
			const mid = strokesAt((low.t + high.t) / 2)
			const left = far(low.samples, mid.samples)
			// Only a right half wider than the left is followed, so its distance need only be exact past the left's
			const right = far(mid.samples, high.samples, left.px)
			;[low, high, gap] = left.px >= right.px ? [low, mid, left] : [mid, high, right]
			const before = gaps.at(-1) ?? 0
			gaps.push(gap.px)
			standing = gap.px >= PLATEAU * before ? standing + 1 : 0
			if (gap.px < POP_PX) settled = 'motion'
			else if (standing >= PLATEAU_RUN) settled = 'pop'
			else if (before < FAR_PX && 2 * gap.px - before < MOTION_FLOOR) settled = 'motion'
			else if (level === job.depth) settled = gap.px >= CAP_KEEPS * (gaps[level - 2] ?? 0) ? 'pop' : 'motion'
		}
		if (settled !== 'pop') continue
		const [t, width] = [(low.t + high.t) / 2, high.t - low.t]
		// Settled as a pop, narrowed past the settling only to read its ink, which a wide interval's motion would swell
		while (high.t - low.t > INK_WIDTH) {
			const mid = strokesAt((low.t + high.t) / 2)
			const left = far(low.samples, mid.samples)
			const right = far(mid.samples, high.samples, left.px)
			;[low, high] = left.px >= right.px ? [low, mid] : [mid, high]
		}
		const [lowFrame, highFrame] = [sampledAt(low.t), sampledAt(high.t)]
		const across = lap(meter, 'raster', () => inkAcross(lowFrame, highFrame, size))
		pops.push({ t, ...gap, width, ink: across.moved.ink, area: across.pixels, mass: across.region.mass })
	}
	return pops
}

/**
 * `result`, run against catalog order, as the strategy that draws its frames backward, or undefined when none does
 * - the other way of Both turning first is Both turning last run backward, and the reverse: frames at 1 − t, each motion moved onto the frame it now ends at, ends swapped
 * - the other way of any other strategy draws no frame the pair plays
 */
const reversed = (result: BenchResult): BenchResult | undefined => {
	const mirror =
		result.strategy === 'both before' ? 'both after' : result.strategy === 'both after' ? 'both before' : undefined
	if (!mirror) return
	const frames = result.frames.toReversed()
	return {
		...result,
		from: result.to,
		to: result.from,
		strategy: mirror,
		frames: frames.map((frame, i) => ({ ...frame, t: 1 - frame.t, motion: i ? frames[i - 1]?.motion : 0 })),
		pops: result.pops?.map((pop) => ({ ...pop, t: 1 - pop.t })) ?? null,
		ends: result.ends.toReversed(),
		mirrored: true,
	}
}

/** `result` as its pair's board cell takes it, in catalog order, or undefined when it is not one of the cell's `strategiesBetween`: a turn before or after where nothing turns draws as turning during */
export const canonical = (result: BenchResult, strategiesBetween: ReturnType<typeof strategyLookup>) => {
	const forward = inCatalogOrder(result) ? result : reversed(result)
	return forward && strategiesBetween(forward.from, forward.to).includes(forward.strategy) ? forward : undefined
}
