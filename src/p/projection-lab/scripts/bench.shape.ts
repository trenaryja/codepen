import * as R from 'https://esm.sh/remeda'
import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'

/** What a grid frame records of its shape: the share of the sphere drawn, its outline's solidity, and the tracked points' spread before and after the stage fit */
export type ShapeFrame = { t: number; shown?: number; solidity?: number; sizeBefore?: number; sizeAfter?: number }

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

/** Root-mean-square distance in px of the finite `positions` from their centroid: how large the map's tracked points spread; undefined under two points */
export const spreadOf = (positions: readonly (readonly number[])[]) => {
	const seen = positions
		.map(([x, y]): Xy => [x ?? NaN, y ?? NaN])
		.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
	if (seen.length < 2) return
	const [cx, cy] = [R.meanBy(seen, ([x]) => x), R.meanBy(seen, ([, y]) => y)]
	return Math.sqrt(R.meanBy(seen, ([x, y]) => (x - cx) ** 2 + (y - cy) ** 2))
}

/** An outline's solidity leaving the range its ends span by this much fails a blend: over the 179 verdicts it fails 2 of 11 reds and 0 of 168 greens (0.02 fails 9 greens) */
export const SOLIDITY_EXCURSION = 0.05

/** The tracked points' spread after the fit leaving the range its ends span by this share of the range's top fails a blend: over the 179 verdicts it fails 1 red and 0 greens (0.1 fails 5 greens) */
export const SIZE_EXCURSION = 0.25

/**
 * The shape measures a frame carries, each read against the range its two ends span
 * - `relative`: the excursion is a share of the range's top, for px; the others are fractions already
 * - `thresholds`: the candidates the verdicts verb scores
 * - `limit`: the excursion that counts against clean; shown share has none, since no threshold tried separated its reds from its greens (0.05 fails 2 reds and 4 greens)
 */
export const SHAPE_MEASURES: readonly {
	name: string
	pick: (f: ShapeFrame) => number | undefined
	relative: boolean
	thresholds: readonly number[]
	limit?: number
}[] = [
	{ name: 'shown share', pick: (f) => f.shown, relative: false, thresholds: [0.02, 0.05, 0.1] },
	{
		name: 'solidity',
		pick: (f) => f.solidity,
		relative: false,
		thresholds: [0.02, SOLIDITY_EXCURSION, 0.1],
		limit: SOLIDITY_EXCURSION,
	},
	{ name: 'size before fit', pick: (f) => f.sizeBefore, relative: true, thresholds: [0.1, 0.25, 0.5] },
	{
		name: 'size after fit',
		pick: (f) => f.sizeAfter,
		relative: true,
		thresholds: [0.1, SIZE_EXCURSION, 0.5],
		limit: SIZE_EXCURSION,
	},
]

export type ShapeMeasure = (typeof SHAPE_MEASURES)[number]

/** The names of the measures whose excursion reaches their limit */
export const shapeFailures = (frames: readonly ShapeFrame[]) =>
	SHAPE_MEASURES.filter(
		(measure) => measure.limit !== undefined && (excursionOf(frames, measure)?.excursion ?? 0) >= measure.limit,
	).map((measure) => measure.name)

/** How far the interior frames' `measure` leaves the range its two end frames span, and at which t; undefined when an end is missing or NaN, both ends are 0 (nothing to leave), or every interior frame lacks it */
export const excursionOf = (frames: readonly ShapeFrame[], measure: ShapeMeasure) => {
	const [first, last] = [frames[0], frames.at(-1)]
	const [start, end] = [first, last].map((frame) => (frame ? measure.pick(frame) : undefined))
	if (frames.length < 3 || start === undefined || end === undefined) return
	if (!Number.isFinite(start) || !Number.isFinite(end) || (start === 0 && end === 0)) return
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
