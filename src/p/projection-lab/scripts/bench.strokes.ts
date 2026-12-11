import * as R from 'https://esm.sh/remeda'
import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'
import type { LAYERS } from '../stage'

/** Spacing drawn strokes are sampled at; a measured distance reads up to half of it short */
const SAMPLE_PX = 1
const CELL_PX = 8
const FAR_RINGS = 16
/** Distances read as at most this; past it, any two frames already differ beyond doubt */
export const FAR_PX = (FAR_RINGS + 1) * CELL_PX
/** Prime, so stepping by it visits every sample in an order that finds far ones early */
const STRIDE = 7919

/** Every stroke the pen draws but borders, inside the margin, as samples at most SAMPLE_PX apart */
type Strokes = { xs: Float64Array; ys: Float64Array; joined: Uint8Array }
/** Strokes as they are sampled, before their length is known; `joined[k]` is whether sample k's stroke runs on to k + 1 */
type Sampling = { xs: number[]; ys: number[]; joined: boolean[] }
/** A `columns` × `rows` block of screen cells from cell (`left`, `top`), cell i = row × columns + column holding samples items[starts[i]] up to items[starts[i + 1]] */
type Cells = { left: number; top: number; columns: number; rows: number; starts: Int32Array; items: Int32Array }
export type Samples = Strokes & { cells: Cells }

/** Each ring of cells round a center as flat column, row offsets, nearest ring first */
const NO_OFFSETS = new Int8Array(0)
const RINGS = R.range(0, FAR_RINGS + 1).map((ring) =>
	Int8Array.from(
		R.range(-ring, ring + 1).flatMap((i) =>
			(Math.abs(i) === ring ? R.range(-ring, ring + 1) : R.unique([-ring, ring])).flatMap((j) => [i, j]),
		),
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
const sample = (samples: Sampling, run: ProjectedRun, spanInMargin: ReturnType<typeof marginSpan>) => {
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

/** The strokes of `drawing` but its borders, sampled and binned into cells, over a stage of `size` */
export const sampleDrawing = (
	drawing: Record<keyof typeof LAYERS, readonly ProjectedRun[]>,
	size: readonly [number, number],
) => {
	const spanInMargin = marginSpan(size)
	const sampling: Sampling = { xs: [], ys: [], joined: [] }
	for (const run of [...drawing.sphere, ...drawing.graticule, ...drawing.land]) sample(sampling, run, spanInMargin)
	// Typed, so the distance loops read them without holes or boxing
	const strokes: Strokes = {
		xs: Float64Array.from(sampling.xs),
		ys: Float64Array.from(sampling.ys),
		joined: Uint8Array.from(sampling.joined, Number),
	}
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
		for (let k = 0; k < xs.length; k++) {
			const next = joined[k] === 1 ? k + 1 : k
			const x = xs[k] ?? 0
			const x1 = xs[next] ?? 0
			const y0 = ys[k] ?? 0
			const y1 = ys[next] ?? 0
			const [rowFrom, rowTo] = [cellOf(Math.min(y0, y1)), cellOf(Math.max(y0, y1))]
			const [columnFrom, columnTo] = [cellOf(Math.min(x, x1)), cellOf(Math.max(x, x1))]
			for (let row = rowFrom; row <= rowTo; row++)
				for (let column = columnFrom; column <= columnTo; column++) visit((row - top) * columns + column - left, k)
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
	const dx = joined[k] === 1 ? (xs[k + 1] ?? ax) - ax : 0
	const dy = joined[k] === 1 ? (ys[k + 1] ?? ay) - ay : 0
	const length = dx * dx + dy * dy
	const along = length ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length)) : 0
	const ex = x - ax - along * dx
	const ey = y - ay - along * dy
	return ex * ex + ey * ey
}

/** Distance from a point to the nearest sampled stroke, given up as soon as one is under `enough` */
export const nearest = (samples: Samples, x: number, y: number, enough: number) => {
	const { left, top, columns, rows, starts, items } = samples.cells
	const column = cellOf(x)
	const row = cellOf(y)
	const inset = Math.min(x - column * CELL_PX, (column + 1) * CELL_PX - x, y - row * CELL_PX, (row + 1) * CELL_PX - y)
	const enoughSquared = enough * enough
	let best = FAR_PX * FAR_PX
	// Indexed, not entries(): the iterator and its pair per call cost a whole job 3–5% in an interleaved A/B
	for (let ring = 0; ring <= FAR_RINGS; ring++) {
		const offsets = RINGS[ring] ?? NO_OFFSETS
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
export const hausdorff = (a: Samples, b: Samples, floor = 0) => {
	const there = directed(a, b, floor)
	const back = directed(b, a, there.px)
	return back.px > there.px ? back : there
}
