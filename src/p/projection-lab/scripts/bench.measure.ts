import { type GeoProjection, geoStream } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import { inCatalogOrder, type strategyLookup } from '../Board.status'
import { diagnoseProjection } from '../components/GeoMap/GeoMap.diagnose'
import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'
import { STRATEGY_KEYS, strategyOf } from '../components/GeoMap/GeoMap.interpolate'
import { HEIGHT, LAYERS, WIDTH, drawOnStage, pairOf } from '../stage'
import { DEGREES } from '../utils/rotation.utils'
import { changedRegion, inkChange, inkOf } from './bench.ink'

/** Spacing drawn strokes are sampled at; a measured distance reads up to half of it short */
const SAMPLE_PX = 1
const CELL_PX = 8
const FAR_RINGS = 16
/** Distances read as at most this; past it, any two frames already differ beyond doubt */
const FAR_PX = (FAR_RINGS + 1) * CELL_PX
/** Prime, so stepping by it visits every sample in an order that finds far ones early */
const STRIDE = 7919
/**
 * A jump between frames still this wide once bisection has shrunk their gap in t to nothing is a pop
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
	coverage: z.number(),
	buildMs: z.number(),
	/** Fit and draw */
	drawMs: z.number(),
	/** Mean px the drawing moved since the previous grid frame */
	motion: z.number().optional(),
	/** Sphere and land runs left open, which SVG fills shut with a chord */
	open: z.number().optional(),
})
const popSchema = z.object({
	t: z.number(),
	px: z.number(),
	x: z.number(),
	y: z.number(),
	/** The largest change in ink any pixel sees across it; absent from runs before ink was measured */
	ink: z.number().optional(),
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

/** Every stroke the pen draws but borders, inside the margin, as samples at most SAMPLE_PX apart */
type Strokes = { xs: number[]; ys: number[]; joined: boolean[] }
/** A `columns` × `rows` block of screen cells from cell (`left`, `top`), cell i = row × columns + column holding samples items[starts[i]] up to items[starts[i + 1]] */
type Cells = { left: number; top: number; columns: number; rows: number; starts: Int32Array; items: Int32Array }
type Samples = Strokes & { cells: Cells }

/** Each ring of cells round a center as flat column, row offsets, nearest ring first */
const RINGS = R.range(0, FAR_RINGS + 1).map((ring) =>
	R.range(-ring, ring + 1).flatMap((i) =>
		(Math.abs(i) === ring ? R.range(-ring, ring + 1) : R.unique([-ring, ring])).flatMap((j) => [i, j]),
	),
)
/**
 * Where segment a→b lies inside a margin one stage wide round the box, as t from a: off-screen strokes can't pop
 * - never clamped onto it: clamping a segment's far end bends the part on screen (a contour pop read 1.52 px for 1.28)
 */
const marginSpan =
	([width, height]: readonly [number, number]) =>
	(ax: number, ay: number, bx: number, by: number) => {
		let [enter, leave] = [0, 1]
		for (const [p, q] of [
			[ax - bx, ax + width],
			[bx - ax, 2 * width - ax],
			[ay - by, ay + height],
			[by - ay, 2 * height - ay],
		] as const) {
			if (p === 0 && q < 0) return
			if (p < 0) enter = Math.max(enter, q / p)
			if (p > 0) leave = Math.min(leave, q / p)
		}
		return enter <= leave ? ([enter, leave] as const) : undefined
	}

/** Appends one stroke as samples SAMPLE_PX apart, broken wherever it leaves the margin or a point is not finite */
const sample = (samples: Strokes, run: ProjectedRun, spanInMargin: ReturnType<typeof marginSpan>) => {
	const line = run.closed ? [...run.points, ...run.points.slice(0, 2)] : run.points
	let joins = false
	for (let i = 2; i < line.length; i += 2) {
		const [ax = NaN, ay = NaN, bx = NaN, by = NaN] = [line[i - 2], line[i - 1], line[i], line[i + 1]]
		const span = [ax, ay, bx, by].every(Number.isFinite) ? spanInMargin(ax, ay, bx, by) : undefined
		if (!span) {
			joins = false
			continue
		}
		const [enter, leave] = span
		const [fromX, fromY] = [ax + enter * (bx - ax), ay + enter * (by - ay)]
		const [toX, toY] = [ax + leave * (bx - ax), ay + leave * (by - ay)]
		const count = Math.max(1, Math.ceil(Math.hypot(toX - fromX, toY - fromY) / SAMPLE_PX))
		const resumes = joins && enter === 0
		if (resumes) samples.joined[samples.joined.length - 1] = true
		for (let k = resumes ? 1 : 0; k <= count; k++) {
			samples.xs.push(fromX + ((toX - fromX) * k) / count)
			samples.ys.push(fromY + ((toY - fromY) * k) / count)
			samples.joined.push(k < count)
		}
		joins = leave === 1
	}
}

const sampleDrawing = (
	drawing: Record<keyof typeof LAYERS, readonly ProjectedRun[]>,
	spanInMargin: ReturnType<typeof marginSpan>,
) => {
	const strokes: Strokes = { xs: [], ys: [], joined: [] }
	for (const run of [...drawing.sphere, ...drawing.graticule, ...drawing.land]) sample(strokes, run, spanInMargin)
	return { ...strokes, cells: cellsOf(strokes) }
}

const cellOf = (value: number) => Math.floor(value / CELL_PX)

/** Bins each sample's stroke into every cell its bounding box touches; flat arrays, since a Map of buckets cost `nearest` most of its time */
const cellsOf = ({ xs, ys, joined }: Strokes) => {
	let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
	for (const [k, x] of xs.entries()) {
		const y = ys[k] ?? 0
		;[minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)]
	}
	const [left, top] = [cellOf(minX), cellOf(minY)]
	const [columns, rows] = xs.length ? [cellOf(maxX) - left + 1, cellOf(maxY) - top + 1] : [0, 0]
	const eachCell = (visit: (cell: number, k: number) => void) => {
		for (const [k, x] of xs.entries()) {
			const next = joined[k] === true ? k + 1 : k
			const [x1 = x, y0 = 0, y1 = y0] = [xs[next], ys[k], ys[next]]
			for (let row = cellOf(Math.min(y0, y1)); row <= cellOf(Math.max(y0, y1)); row++)
				for (let column = cellOf(Math.min(x, x1)); column <= cellOf(Math.max(x, x1)); column++)
					visit((row - top) * columns + column - left, k)
		}
	}
	const starts = new Int32Array(columns * rows + 1)
	eachCell((cell) => {
		starts[cell + 1] = (starts[cell + 1] ?? 0) + 1
	})
	for (let i = 1; i < starts.length; i++) starts[i] = (starts[i] ?? 0) + (starts[i - 1] ?? 0)
	const items = new Int32Array(starts.at(-1) ?? 0)
	const filled = starts.slice()
	eachCell((cell, k) => {
		const at = filled[cell] ?? 0
		items[at] = k
		filled[cell] = at + 1
	})
	return { left, top, columns, rows, starts, items }
}

/** Squared, from a point to the stroke from sample k to the next; the hot loop, so no destructuring or helpers */
const squaredDistance = ({ xs, ys, joined }: Samples, k: number, x: number, y: number) => {
	const ax = xs[k] ?? 0
	const ay = ys[k] ?? 0
	const dx = joined[k] === true ? (xs[k + 1] ?? ax) - ax : 0
	const dy = joined[k] === true ? (ys[k + 1] ?? ay) - ay : 0
	const length = dx * dx + dy * dy
	const along = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0
	const ex = x - ax - along * dx
	const ey = y - ay - along * dy
	return ex * ex + ey * ey
}

/** Distance from a point to the nearest sampled stroke, given up as soon as one is under `enough` */
const nearest = (samples: Samples, x: number, y: number, enough: number) => {
	const { left, top, columns, rows, starts, items } = samples.cells
	const column = cellOf(x)
	const row = cellOf(y)
	const inset = Math.min(x - column * CELL_PX, (column + 1) * CELL_PX - x, y - row * CELL_PX, (row + 1) * CELL_PX - y)
	const enoughSquared = enough * enough
	let best = FAR_PX * FAR_PX
	// Indexed, not entries(): the iterator and its pair per call cost a whole job 3–5% in an interleaved A/B
	for (let ring = 0; ring <= FAR_RINGS; ring++) {
		const offsets = RINGS[ring] ?? []
		for (let o = 0; o < offsets.length; o += 2) {
			const c = column + (offsets[o] ?? 0) - left
			const r = row + (offsets[o + 1] ?? 0) - top
			if (c < 0 || r < 0 || c >= columns || r >= rows) continue
			const end = starts[r * columns + c + 1] ?? 0
			for (let i = starts[r * columns + c] ?? 0; i < end; i++) {
				best = Math.min(best, squaredDistance(samples, items[i] ?? 0, x, y))
				if (best < enoughSquared) return Math.sqrt(best)
			}
		}
		// A stroke not met yet lies outside the square scanned, `ring` cells past the point's own cell; binning by bounding box puts every stroke crossing it in a cell scanned
		if (best <= (ring * CELL_PX + inset) ** 2) return Math.sqrt(best)
	}
	return Math.sqrt(best)
}

/** How far the drawing at `from` lies from the one at `to`, and where: the max over `from`'s samples (Taha and Hanbury's early break), or `floor` itself when none lies further */
const directed = (from: Samples, to: Samples, floor: number) => {
	const count = from.xs.length
	const stride = count % STRIDE ? STRIDE : 1
	let worst = { px: floor, x: 0, y: 0 }
	for (let step = 0; step < count && worst.px < FAR_PX; step++) {
		const i = (step * stride) % count
		const x = from.xs[i] ?? 0
		const y = from.ys[i] ?? 0
		const px = nearest(to, x, y, worst.px)
		if (px > worst.px) worst = { px, x, y }
	}
	return worst
}

/** Each direction's max starts from the larger already known, so more samples quit early; `floor` itself when neither drawing lies further from the other */
const hausdorff = (a: Samples, b: Samples, floor = 0) => {
	const there = directed(a, b, floor)
	const back = directed(b, a, there.px)
	return back.px > there.px ? back : there
}

/** Points spread evenly over the sphere (a Fibonacci lattice) whose screen positions say how fast the map moves; distance between strokes can't, since a stroke sliding along itself reads as still */
const TRACKED = R.times(2000, (i): [number, number] => {
	const height = 1 - (2 * (i + 0.5)) / 2000
	const turn = i * Math.PI * (3 - Math.sqrt(5))
	return [Math.atan2(Math.sin(turn), Math.cos(turn)) * DEGREES, Math.asin(height) * DEGREES]
})

/** Where each tracked point lands on screen, NaN where the clip hides it */
const trackedPositions = (projection: GeoProjection) =>
	TRACKED.map((coordinates) => {
		let position = [NaN, NaN]
		const sink = {
			point: (x: number, y: number) => void (position = [x, y]),
			lineStart: () => {},
			lineEnd: () => {},
			polygonStart: () => {},
			polygonEnd: () => {},
		}
		geoStream({ type: 'Point', coordinates }, projection.stream(sink))
		return position
	})

const onStage = ([x = NaN, y = NaN]: readonly number[], [width, height]: readonly [number, number]) =>
	x >= 0 && y >= 0 && x <= width && y <= height

/** Mean px the tracked points visible in both frames moved between them; one pair of frames' share of the map's on-screen speed */
const meanMotion = (from: number[][], to: number[][], size: readonly [number, number]) => {
	const moves = R.zip(from, to)
		.filter(([a, b]) => [...a, ...b].every(Number.isFinite) && (onStage(a, size) || onStage(b, size)))
		.map(([[ax = 0, ay = 0], [bx = 0, by = 0]]) => Math.hypot(bx - ax, by - ay))
	return moves.length ? R.mean(moves) : 0
}

/** A job's strategy prepared on its pair, drawing any t as a frame on the job's stage */
export const prepareJob = (job: BenchJob) => {
	const draw = strategyOf(job.strategy).prepare(pairOf(job.from, job.to, job.via))
	// The hold reads on first draw, each of Via's legs on its own; the same draws again cost only their builds
	const timedDraws = () => {
		const start = performance.now()
		for (const t of [0.25, 0.75]) draw(t, job.view)
		return performance.now() - start
	}
	const prepareMs = timedDraws() - timedDraws()
	const size = job.stage ?? [WIDTH, HEIGHT]
	const spanInMargin = marginSpan(size)
	const frameAt = (t: number) => {
		const start = performance.now()
		const { projection } = draw(t, job.view)
		const built = performance.now()
		const drawing = drawOnStage(projection, LAYERS, { size })
		return { t, projection, buildMs: built - start, drawMs: performance.now() - built, drawing }
	}
	const sampledAt = (t: number) => {
		const frame = frameAt(t)
		return { ...frame, samples: sampleDrawing(frame.drawing, spanInMargin) }
	}
	return { job, size, prepareMs, frameAt, sampledAt }
}
export type Prepared = ReturnType<typeof prepareJob>
type Sampled = ReturnType<Prepared['sampledAt']>

/** Px round a sample its stroke's ink reaches: the rim's 1 px half-width and a pixel of antialiasing */
const INK_REACH = 2

/**
 * Two frames' ink change: the most any pixel sees, and round the strokes that moved POP_PX or more, the most there and how far those that changed it INK_POP moved
 * - read apart, a seam opening 20 px under Antarctica's fill, inkless, and the rim's resampling shading 0.05 elsewhere failed Ginzburg IX → Airocean's end
 */
const inkAcross = (low: Sampled, high: Sampled, size: readonly [number, number]) => {
	const [before, after] = [inkOf(low.drawing, size), inkOf(high.drawing, size)]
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
	return { ...inkChange(before, after, size), moved, region: changedRegion(before, after, size, INK_POP) }
}

/**
 * How `near` differs from `end` once its fit is lined up with the end's: how far the rescale lining them up moves a stage corner, and the summed ink change of the most changed region, its pixels each changed INK_SHADING or more
 * - lined up: Ginzburg IX → HEALPix's fit rescaled 0.53 px at the corners across its start (Own), region 173 over the whole map, and judged green in playback
 */
const shapeChange = (near: Sampled, end: Sampled, endInk: Float32Array, size: readonly [number, number]) => {
	const ratio = end.projection.scale() / near.projection.scale()
	const [endX, endY] = end.projection.translate()
	const [nearX, nearY] = near.projection.translate()
	/** A stroke point's coordinate `i`, x when even, in the end's fit */
	const linedUp = (value: number, i: number) =>
		i % 2 ? ratio * (value - nearY) + endY : ratio * (value - nearX) + endX
	const [width, height] = size
	const corners = [0, width].flatMap((x) => [0, height].map((y) => Math.hypot(linedUp(x, 0) - x, linedUp(y, 1) - y)))
	const lined = R.mapValues(near.drawing, (runs) => runs.map((run) => ({ ...run, points: run.points.map(linedUp) })))
	return { fit: Math.max(...corners), shape: changedRegion(endInk, inkOf(lined, size), size, INK_SHADING).mass }
}

/** Each end's jump, then, unless one jumped (or `whole`), the grid frames' diagnoses: all of a job but its pop search; `diagnose` lets a caller time them */
export const surveyJob = (
	{ job, size, prepareMs, frameAt, sampledAt }: Prepared,
	whole = false,
	diagnose = diagnoseProjection,
) => {
	const ends = [0, 1].map((end) => {
		const endFrame = sampledAt(end)
		const endInk = inkOf(endFrame.drawing, size)
		const [first, ...rest] = END_DEPTHS.map((depth) => sampledAt(Math.abs(end - depth)))
		if (!first) throw new Error('END_DEPTHS is empty')
		const { moved, region, ...ink } = inkAcross(first, endFrame, size)
		const changes = [first, ...rest].map((near) => shapeChange(near, endFrame, endInk, size))
		return {
			...ink,
			px: moved.px,
			region: region.mass,
			fit: Math.max(...changes.map((x) => x.fit)),
			shape: Math.max(...changes.map((x) => x.shape)),
		}
	})
	// The job has failed already, and over 240 pairs skipping the grid then cut the bench's time by 79%
	if (!whole && ends.some(endJumps)) return { frames: [], pops: [], ends, prepareMs }
	const frames: z.infer<typeof frameSchema>[] = []
	let tracked: number[][] | undefined
	for (const step of R.range(0, job.steps + 1)) {
		const frame = frameAt(step / job.steps)
		const moved = trackedPositions(frame.projection)
		const diagnosis = diagnose(frame.projection)
		frames.push({
			t: frame.t,
			folds: diagnosis.folds.length,
			overlaps: diagnosis.overlaps.length,
			tears: diagnosis.tears.length,
			coverage: diagnosis.coverage,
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

/** Every pop: each grid interval bisected toward its wider half, `depth` times or until it closes under POP_PX */
export const searchPops = ({ job, size, sampledAt }: Prepared) => {
	const pops: z.infer<typeof popSchema>[] = []
	let previous: Sampled | undefined
	for (const step of R.range(0, job.steps + 1)) {
		const frame = sampledAt(step / job.steps)
		let [low, high] = [previous, frame]
		previous = frame
		if (!low) continue
		let gap = hausdorff(low.samples, high.samples)
		for (let level = 0; level < job.depth && gap.px >= POP_PX; level++) {
			const mid = sampledAt((low.t + high.t) / 2)
			const left = hausdorff(low.samples, mid.samples)
			// Only a right half wider than the left is followed, so its distance need only be exact past the left's
			const right = hausdorff(mid.samples, high.samples, left.px)
			;[low, high, gap] = left.px >= right.px ? [low, mid, left] : [mid, high, right]
		}
		if (gap.px >= POP_PX) pops.push({ t: (low.t + high.t) / 2, ...gap, ink: inkAcross(low, high, size).moved.ink })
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
