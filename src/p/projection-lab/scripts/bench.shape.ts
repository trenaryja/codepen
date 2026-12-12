import * as R from 'https://esm.sh/remeda'
import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'

/** What a grid frame records of its shape: the share of the sphere drawn, its outline's solidity, the tracked points' spread before and after the stage fit, the share of the sphere's filled area the land fills, the largest landmass's share of the land, and the log of its outline's width to height */
export type ShapeFrame = {
	t: number
	shown?: number
	solidity?: number
	sizeBefore?: number
	sizeAfter?: number
	landShare?: number
	topShare?: number
	outlineRatio?: number
}

type Xy = readonly [number, number]

const cross = ([ox, oy]: Xy, [ax, ay]: Xy, [bx, by]: Xy) => (ax - ox) * (by - oy) - (ay - oy) * (bx - ox)

/** Twice the signed area a closed ring of `points` encloses, closed by a chord as SVG fills it */
const twiceArea = (points: readonly Xy[]) =>
	R.sumBy(points, ([x0, y0], i) => {
		const [x1, y1] = points[(i + 1) % points.length] ?? [x0, y0]
		return x0 * y1 - x1 * y0
	})

/** Area of the convex hull of `points` (Andrew's monotone chain) */
const hullArea = (points: readonly Xy[]) => {
	const half = (order: readonly Xy[]) => {
		const chain: Xy[] = []
		for (const point of order) {
			for (let n = chain.length; n >= 2; n = chain.length) {
				const [a, b] = [chain[n - 2], chain[n - 1]]
				if (!a || !b || cross(a, b, point) > 0) break
				chain.pop()
			}
			chain.push(point)
		}
		return chain.slice(0, -1)
	}
	const sorted = R.sortBy(
		points,
		([x]) => x,
		([, y]) => y,
	)
	return Math.abs(twiceArea([...half(sorted), ...half(sorted.toReversed())])) / 2
}

const finitePoints = ({ points }: ProjectedRun) =>
	R.range(0, points.length / 2)
		.map((i): Xy => [points[2 * i] ?? NaN, points[2 * i + 1] ?? NaN])
		.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))

/**
 * The drawn outline's area over its convex hull's: 1 for a disc or a rounded square, less as notches open in it; undefined when nothing finite is drawn
 * - the outline is the sphere layer's runs, each enclosing its own area, so an interrupted map's lobes sum against the hull of all of them
 */
export const solidityOf = (outline: readonly ProjectedRun[]) => {
	const points = outline.flatMap(finitePoints)
	const hull = points.length > 2 ? hullArea(points) : 0
	return hull > 0
		? Math.min(1, R.sumBy(outline, (run) => Math.abs(twiceArea(finitePoints(run))) / 2) / hull)
		: undefined
}

/**
 * The natural log of the drawn outline's width over its height, the box around the sphere layer's finite points; undefined when nothing finite is drawn or the box has no width or height
 * - in log space a map twice as wide as high and one twice as high as wide sit equally far from square (±0.69)
 */
export const outlineRatioOf = (outline: readonly ProjectedRun[]) => {
	const points = outline.flatMap(finitePoints)
	if (!points.length) return
	const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)]
	const [width, height] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
	return width > 0 && height > 0 ? Math.log(width / height) : undefined
}

/**
 * The largest land run's share of the land runs' summed areas, each run one landmass's outline as the clip leaves it; undefined when no land is drawn
 * - one fill inflating over the rest reads high
 */
export const topShareOf = (land: readonly ProjectedRun[]) => {
	const areas = land.map((run) => Math.abs(twiceArea(finitePoints(run))) / 2)
	const total = R.sum(areas)
	return total > 0 ? Math.max(...areas) / total : undefined
}

/** Root-mean-square distance in px of the finite `positions` from their centroid: how large the map's tracked points spread; undefined under two points */
export const spreadOf = (positions: readonly (readonly number[])[]) => {
	const seen = positions
		.map(([x, y]): Xy => [x ?? NaN, y ?? NaN])
		.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
	if (seen.length < 2) return
	const [cx, cy] = [R.meanBy(seen, ([x]) => x), R.meanBy(seen, ([, y]) => y)]
	return Math.sqrt(R.meanBy(seen, ([x, y]) => (x - cx) ** 2 + (y - cy) ** 2))
}

/**
 * An outline's solidity leaving the range its ends span by this much fails a blend
 * - scored over the 181 verdicts (12 reds, 169 greens), reds caught / greens wrongly failed: 0.02: 6/12, 10/169; 0.05: 5/12, 1/169; 0.06 to this 0.07: 5/12, 0/169; 0.1: 5/12, 0/169
 * - the greens' top excursions are Mercator → Collignon polyhedral (Cap) 0.057, Equirectangular → Polyconic 0.045 and Ginzburg IX → Conic equidistant and → Bonne 0.043; the five reds caught read 0.107 (Azimuthal equal-area → Transverse Mercator, Both), 0.115 (Stereographic → Ginzburg IX, Both), 0.54, 0.59 and 0.93; the next red under them, Orthographic → Stereographic (Lune), reads 0.038 and is no solidity case
 * - any limit in [0.057, 0.107) scores the same on the verdicts; 0.07 sits 0.013 over the top green and 0.037 under the lowest red caught
 * - in the 170-pair sample (steps 8) 17 picks fail on solidity alone; at 0.07 two leave (Transverse Mercator → Baker dinomic Lune 0.056, Bertin 1953 → Cox Raw before 0.063) and 15 stay, three of them unjudged at 0.097 to 0.100
 */
export const SOLIDITY_EXCURSION = 0.07

/** The tracked points' spread after the fit leaving the range its ends span by this share of the range's top fails a blend: over the 179 verdicts it fails 1 red and 0 greens (0.1 fails 5 greens) */
export const SIZE_EXCURSION = 0.25

/**
 * The land's share of the sphere's filled pixels leaving the range its ends span by this share of the range's top fails a blend
 * - scored over the 179 verdicts (11 reds, 168 greens), reds caught / greens wrongly failed: 0.1: 6/11, 7/168; this 0.25: 6/11, 3/168; 0.5: 5/11, 3/168; 0.75: 3/11, 3/168
 * - the 3 greens are Ginzburg IX and Wagner IV → Interrupted sinusoidal and Ginzburg IX → Interrupted Mollweide hemispheres (Both before), whose land share reads 1.0 mid-blend (Ginzburg IX → Interrupted sinusoidal, 0.9999 at t = 0.8, against 0.31 and 0.29 at its ends); each already fails on its 0.26-ink pops, so no green that passed the other detectors fails (0.1 fails 4 more: its greens' excursions reach 0.161, the reds' lowest caught is 0.285)
 * - of the five reds the landshare row named it catches Eckert III and Natural Earth → Conic conformal (Via, excursion 0.68 and 0.76), Hammer → Conic conformal (Both, 0.96) and Stereographic → Azimuthal equidistant (Cap, 0.56); Mercator → Van der Grinten IV (Via) stays clean at every threshold
 */
export const LAND_SHARE_EXCURSION = 0.25

/**
 * The outline's log width to height ratio leaving the range its ends span by this fails a blend (0.2 is a ratio 1.22 times either end's)
 * - scored over the 179 verdicts (11 reds, 168 greens), reds caught / greens wrongly failed: 0.1: 3/11, 3/168; 0.15: 3/11, 3/168; this 0.2: 3/11, 0/168; 0.3: 2/11, 0/168; 0.5: 1/11, 0/168
 * - the highest excursion of a green clean without it is 0.179 (Ginzburg IX → Polyconic, Raw, at t = 0.531), the lowest of the reds it catches 0.223 (Mercator → Van der Grinten IV, Via, at t = 0.5; its outline's width to height runs 0.87, 2.0, 1.6), so the limit sits 0.021 from either and a blend between them is the unknown; the green past it, Ginzburg IX → Gingery (Both before, 0.193), already fails on its overlaps and pop
 * - catches the other two reds the measure moves: Laskowski → Craig (Lune, 0.564) and Stereographic → Ginzburg IX (Both, 0.351)
 */
export const OUTLINE_RATIO_EXCURSION = 0.2

/** A frame's t and the value a measure picks from it, the finite ones only */
export type PathPoint = { t: number; value: number }

/**
 * How far the path turns back from the furthest it has gone toward its end, as a share of the range top: 0 for a path that only moves toward its end
 * - a path whose ends are equal has no direction to turn back from, and reads undefined (its excursion measure reads it)
 * - the t is where the path stands furthest back from its best
 */
export const backtrackOf = (path: readonly PathPoint[]) => {
	const [first, last] = [path[0], path.at(-1)]
	if (path.length < 3 || !first || !last || first.value === last.value) return
	const [direction, top] = [Math.sign(last.value - first.value), Math.max(first.value, last.value)]
	let [best, found] = [0, { excursion: 0, t: first.t }]
	for (const { t, value } of path) {
		const progress = direction * (value - first.value)
		best = Math.max(best, progress)
		if ((best - progress) / top > found.excursion) found = { excursion: (best - progress) / top, t }
	}
	return found
}

/** A size path whose ends are under this log ratio apart (a 10% change) has no pace to measure a step against */
const PACE_MIN_TRAVEL = Math.log(1.1)

/**
 * The fastest step between consecutive frames over the even pace, in log size (a zoom is a ratio): 1 for a path at constant speed
 * - the ends' own steps are left out: an end jump is the end check's, and a green's first step reads up to 21 (Bromley → Craig, Contour) against 9.9 for its fastest interior one
 * - a step is read against the t it spans, so a path with frames missing from its interior is not read as an even grid
 * - a frame whose size is 0 or negative has no log and is skipped; undefined where an end is such a frame, where the ends are under `PACE_MIN_TRAVEL` apart, or fewer than five frames remain (two interior steps); the t is the middle of the fastest step
 */
export const paceOf = (path: readonly PathPoint[]) => {
	const sizes = path.filter(({ value }) => value > 0).map(({ t, value }) => ({ t, value: Math.log(value) }))
	const [first, last] = [sizes[0], sizes.at(-1)]
	if (sizes.length < 5 || !first || !last || first.t !== path[0]?.t || last.t !== path.at(-1)?.t) return
	const [net, span] = [Math.abs(last.value - first.value), last.t - first.t]
	if (!(net >= PACE_MIN_TRAVEL) || !(span > 0)) return
	let found: { excursion: number; t: number } | undefined
	for (const [i, { t, value }] of sizes.entries()) {
		const before = sizes[i - 1]
		if (!before || i === 1 || i === sizes.length - 1 || !(t > before.t)) continue
		const pace = (Math.abs(value - before.value) * span) / (net * (t - before.t))
		if (!found || pace > found.excursion) found = { excursion: pace, t: (t + before.t) / 2 }
	}
	return found
}

/**
 * The fastest zoom between consecutive frames: the most the log of the size changes per unit t, and the t of the middle of that step
 * - a zoom is a ratio, so a size doubling over a tenth of the blend reads ln 2 / 0.1 = 6.9, and a blend that holds one rate reads its net log change
 * - `margin` leaves out the steps whose middle sits within it of either end: a fast zoom at an end is a smoothness cost, one mid-blend is a defect (rulings zoom-graded)
 * - a frame whose size is 0 or negative has no log and is skipped, its step spanning the gap; undefined with fewer than two frames or when no step is read
 */
export const zoomRateOf = (path: readonly PathPoint[], margin = 0) => {
	const sizes = path.filter(({ value }) => value > 0).map(({ t, value }) => ({ t, value: Math.log(value) }))
	let found: { excursion: number; t: number } | undefined
	for (const [i, { t, value }] of sizes.entries()) {
		const before = sizes[i - 1]
		if (!before || !(t > before.t)) continue
		const middle = (t + before.t) / 2
		if (middle < margin || middle > 1 - margin) continue
		const rate = Math.abs(value - before.value) / (t - before.t)
		if (!found || rate > found.excursion) found = { excursion: rate, t: middle }
	}
	return found
}

/** `zoom rate off the ends` leaves out the steps whose middle sits within this of t = 0 or 1 */
const ZOOM_END_MARGIN = 0.1

/**
 * A zoom of the size after fit this fast (log size per t) away from the ends fails a blend; a faster one within `ZOOM_END_MARGIN` of an end is a smoothness cost only (`zoom rate`, which has no limit)
 * - scored over the 181 verdicts (12 reds, 169 greens), reds caught / greens wrongly failed: 1.5: 9/12, 1/169; 2.5: 6/12, 1/169; 3: 3/12, 0/169; 5: 3/12, 0/169; the one green is Ginzburg IX → Gingery (Both before, 2.54 at t = 0.87), which already fails on its overlaps and pop, so no clean green fails at 1.5 to 2.5
 * - the clean greens' top off the ends is 1.28 (Mercator → Collignon polyhedral, Cap, at t = 0.82), then 1.01; the lowest red above them reads 1.77 (Hammer → Conic conformal, Both) and Orthographic → Stereographic (Lune), the one red no other detector caught, reads 2.60 at t = 0.70; 1.5 sits 0.22 over the green and 0.27 under that red
 * - over all steps the same reading does not separate them: Bromley → Craig (Contour, green) peaks at 3.07 at t = 0.008 against the Lune red's 2.60 at t = 0.70, and off the ends it reads 0.49; Mercator → Ginzburg IX (Both, green) 2.22 at t = 0.992 reads 0.89
 * - the limit rests on 12 reds, one of them the case it was set for: it is unmeasured on the sample's unjudged pairs
 */
export const ZOOM_RATE_OFF_ENDS = 1.5

/**
 * The size after fit turning back from the furthest it has gone toward its end, by this share of the range top, fails a blend
 * - scored over the 179 verdicts (11 reds, 168 greens; 178 measured, an end jump skipping the rest's grid), reds caught / greens wrongly failed: 0.05: 6/10, 24/168; 0.1: 6/10, 5/168; this 0.15: 5/10, 0/168; 0.2: 3/10, 0/168
 * - the highest of the greens is 0.142 (Collignon → Ginzburg IX, Raw, at its last step), the lowest of the five reds it catches 0.154 (Stereographic → Azimuthal equidistant, Cap), so the limit sits 0.008 from the green and 0.004 from the red; each of the five already fails another detector, so no verdict changes
 * - Orthographic → Stereographic (Lune) reads 0.006 at this commit: its fit size falls from 232 to 130 by t 0.8 and stays, and the last step to 120.5 is an end jump
 */
export const SIZE_BACKTRACK = 0.15

/**
 * The shape measures a frame carries, each read against the range its two ends span
 * - `relative`: the excursion is a share of the range's top, for px and for a share that sits near 0.2 at both ends; the others are fractions already
 * - `thresholds`: the candidates the verdicts verb scores
 * - `limit`: the excursion that counts against clean; size pace (the fastest interior step over the even pace in log size) has none, since its 7 measured reds read 2.7-8.0 and the greens reach 9.9 (Ginzburg IX → Gingery) and 8.7 (Orthographic → Hammer): 3: 6/10, 17/168; 5: 4/10, 8/168; 8: 0/10, 2/168; shown share has none, since no threshold tried separated its reds from its greens (0.05 fails 2 reds and 4 greens), nor has top landmass share, the largest run's share of the land's area (0.05: 4/11 reds, 22/168 greens; 0.1: 2/11, 11/168; 0.2: 1/11, 0/168, the red one already caught; 0.3: 0/11, 0/168), which Mercator → Van der Grinten IV (Via) moves 0.095 and Natural Earth → Conic conformal (Via) 0.077
 */
export const SHAPE_MEASURES: readonly {
	name: string
	pick: (f: ShapeFrame) => number | undefined
	relative: boolean
	thresholds: readonly number[]
	limit?: number
	/** Reads the whole path of `pick` instead of its range excursion: the measure's reading and the t it sits at */
	path?: (path: readonly PathPoint[]) => { excursion: number; t: number } | undefined
}[] = [
	{ name: 'shown share', pick: (f) => f.shown, relative: false, thresholds: [0.02, 0.05, 0.1] },
	{
		name: 'solidity',
		pick: (f) => f.solidity,
		relative: false,
		thresholds: [0.02, 0.05, SOLIDITY_EXCURSION, 0.1],
		limit: SOLIDITY_EXCURSION,
	},
	{
		name: 'land share',
		pick: (f) => f.landShare,
		relative: true,
		thresholds: [0.1, LAND_SHARE_EXCURSION, 0.5, 0.75],
		limit: LAND_SHARE_EXCURSION,
	},
	{
		name: 'top landmass share',
		pick: (f) => f.topShare,
		relative: false,
		thresholds: [0.05, 0.1, 0.2, 0.3],
	},
	{
		name: 'outline ratio',
		pick: (f) => f.outlineRatio,
		relative: false,
		thresholds: [0.1, 0.15, OUTLINE_RATIO_EXCURSION, 0.3, 0.5],
		limit: OUTLINE_RATIO_EXCURSION,
	},
	{ name: 'size before fit', pick: (f) => f.sizeBefore, relative: true, thresholds: [0.1, 0.25, 0.5] },
	{
		name: 'size after fit',
		pick: (f) => f.sizeAfter,
		relative: true,
		thresholds: [0.1, SIZE_EXCURSION, 0.5],
		limit: SIZE_EXCURSION,
	},
	{
		name: 'size backtrack',
		pick: (f) => f.sizeAfter,
		relative: false,
		thresholds: [0.1, SIZE_BACKTRACK, 0.2],
		limit: SIZE_BACKTRACK,
		path: backtrackOf,
	},
	{ name: 'size pace', pick: (f) => f.sizeAfter, relative: false, thresholds: [2, 3, 4, 6], path: paceOf },
	{
		name: 'zoom rate',
		pick: (f) => f.sizeAfter,
		relative: false,
		thresholds: [1.5, 2.5, 3, 5],
		path: (path) => zoomRateOf(path),
	},
	{
		name: 'zoom rate off the ends',
		pick: (f) => f.sizeAfter,
		relative: false,
		thresholds: [ZOOM_RATE_OFF_ENDS, 2.5, 3, 5],
		limit: ZOOM_RATE_OFF_ENDS,
		path: (path) => zoomRateOf(path, ZOOM_END_MARGIN),
	},
]

export type ShapeMeasure = (typeof SHAPE_MEASURES)[number]

/** The names of the measures whose excursion reaches their limit */
export const shapeFailures = (frames: readonly ShapeFrame[]) =>
	SHAPE_MEASURES.filter(
		(measure) => measure.limit !== undefined && (excursionOf(frames, measure)?.excursion ?? 0) >= measure.limit,
	).map((measure) => measure.name)

/** What a path measure reads of the frames' picked values, finite ones only; undefined when an end has none, since what is left of a path is not the path */
const pathExcursionOf = (
	frames: readonly ShapeFrame[],
	read: (path: readonly PathPoint[]) => { excursion: number; t: number } | undefined,
	pick: (f: ShapeFrame) => number | undefined,
) => {
	const path = frames
		.map((frame) => ({ t: frame.t, value: pick(frame) ?? NaN }))
		.filter(({ value }) => Number.isFinite(value))
	const [first, last] = [frames[0], frames.at(-1)]
	return first && last && path[0]?.t === first.t && path.at(-1)?.t === last.t ? read(path) : undefined
}

/** How far the interior frames' `measure` leaves the range its two end frames span, and at which t; undefined when an end is missing or NaN, a relative measure's ends are both 0 (nothing to leave), or every interior frame lacks it */
export const excursionOf = (frames: readonly ShapeFrame[], measure: ShapeMeasure) => {
	if (measure.path) return pathExcursionOf(frames, measure.path, measure.pick)
	const [first, last] = [frames[0], frames.at(-1)]
	const [start, end] = [first, last].map((frame) => (frame ? measure.pick(frame) : undefined))
	if (frames.length < 3 || start === undefined || end === undefined) return
	if (!Number.isFinite(start) || !Number.isFinite(end) || (measure.relative && start === 0 && end === 0)) return
	const [lo, hi] = [Math.min(start, end), Math.max(start, end)]
	let found: { excursion: number; t: number } | undefined
	for (const frame of frames.slice(1, -1)) {
		const value = measure.pick(frame)
		if (value === undefined || !Number.isFinite(value)) continue
		const outside = Math.max(lo - value, value - hi, 0) / (measure.relative ? hi || 1 : 1)
		if (!found || outside > found.excursion) found = { excursion: outside, t: frame.t }
	}
	return found
}
