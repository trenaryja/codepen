import type { ProjectedRun } from '../components/GeoMap/GeoMap.draw'

type Size = readonly [number, number]

/** Share of each pixel `rings` cover, as flat x, y pairs each closed back to its start, overlaps adding up to full */
const coverageOf = (rings: readonly (readonly number[])[], [width, height]: Size) => {
	// One column past the stage, and one more: a line along its right edge still writes the column after it
	const stride = width + 2
	const deltas = new Float32Array(stride * height)
	/** Adds line a→b, all within x 0 to width, as signed area: a running sum along each row then reads its winding (font-rs's accumulation) */
	const addInside = (x0: number, y0: number, x1: number, y1: number) => {
		if (y0 === y1) return
		const sign = y0 < y1 ? 1 : -1
		const [top, bottom] = y0 < y1 ? [y0, y1] : [y1, y0]
		const xAt = (y: number) => x0 + ((x1 - x0) * (y - y0)) / (y1 - y0)
		for (let row = Math.max(0, Math.floor(top)); row < Math.min(height, Math.ceil(bottom)); row++) {
			const [rowTop, rowBottom] = [Math.max(row, top), Math.min(row + 1, bottom)]
			const rise = (rowBottom - rowTop) * sign
			const [xa, xb] = [xAt(rowTop), xAt(rowBottom)]
			const [left, right] = xa < xb ? [xa, xb] : [xb, xa]
			const first = Math.floor(left)
			for (let column = first; column <= Math.max(first, Math.ceil(right) - 1); column++) {
				const [from, to] = [Math.max(column, left), Math.min(column + 1, right)]
				const piece = right > left ? (rise * (to - from)) / (right - left) : rise
				// The share of this column's piece lying right of the line
				const rightOfLine = column + 1 - (from + to) / 2
				const at = row * stride + column
				deltas[at] = (deltas[at] ?? 0) + piece * rightOfLine
				deltas[at + 1] = (deltas[at + 1] ?? 0) + piece * (1 - rightOfLine)
			}
		}
	}
	/** Adds line a→b; left of the stage it covers its rows as a line along x = 0 does, right of it nothing shows */
	const addLine = (ax: number, ay: number, bx: number, by: number) => {
		if (Math.min(ax, bx) >= 0 && Math.max(ax, bx) <= width) return void addInside(ax, ay, bx, by)
		if (![ax, ay, bx, by].every(Number.isFinite)) return
		const splits = [0, width].map((edge) => (edge - ax) / (bx - ax)).filter((t) => t > 0 && t < 1)
		const stops = [0, ...splits.toSorted((a, b) => a - b), 1]
		for (let i = 1; i < stops.length; i++) {
			const [from = 0, to = 1] = [stops[i - 1], stops[i]]
			const [x0, y0, x1, y1] = [ax + (bx - ax) * from, ay + (by - ay) * from, ax + (bx - ax) * to, ay + (by - ay) * to]
			const mid = (x0 + x1) / 2
			if (mid >= width) continue
			if (mid <= 0) addInside(0, y0, 0, y1)
			else addInside(Math.max(0, x0), y0, Math.max(0, x1), y1)
		}
	}
	for (const ring of rings)
		for (let i = 0; i < ring.length; i += 2) {
			const next = (i + 2) % ring.length
			addLine(ring[i] ?? NaN, ring[i + 1] ?? NaN, ring[next] ?? NaN, ring[next + 1] ?? NaN)
		}
	const coverage = new Float32Array(width * height)
	for (let row = 0; row < height; row++) {
		let winding = 0
		for (let column = 0; column < width; column++) {
			winding += deltas[row * stride + column] ?? 0
			coverage[row * width + column] = Math.min(1, Math.abs(winding))
		}
	}
	return coverage
}

/** Each segment of `runs` as a quad `width` wide, all wound one way so where two overlap they add */
const strokeQuads = (runs: readonly ProjectedRun[], width: number) =>
	runs.flatMap(({ points, closed }) => {
		const line = closed ? [...points, ...points.slice(0, 2)] : points
		const quads: number[][] = []
		for (let i = 2; i < line.length; i += 2) {
			const [ax = NaN, ay = NaN, bx = NaN, by = NaN] = [line[i - 2], line[i - 1], line[i], line[i + 1]]
			const length = Math.hypot(bx - ax, by - ay)
			if (!(length > 0)) continue
			// Half the width, a quarter turn clockwise from the segment on screen, so every quad winds the same way
			const [dx, dy] = [((ay - by) / length) * (width / 2), ((bx - ax) / length) * (width / 2)]
			quads.push([ax - dx, ay - dy, bx - dx, by - dy, bx + dx, by + dy, ax + dx, ay + dy])
		}
		return quads
	})

/** Share of the text color base-200 mixes in, against the page */
const BASE = 0.05
const over = (under: number, color: number, alpha: number) => under * (1 - alpha) + color * alpha

/**
 * Share of the text color each pixel of a drawing shows, painted as the pen paints it (style.css)
 * - rim 2 px at 35% under the sphere's base-200 fill, graticule 1 px at 10%, land 22% over base-200, borders 0.5 px of base-200
 * - doubled strokes, a seam's two sides or a quad's corner over its neighbor's, read up to twice their coverage
 */
export const inkOf = (
	drawing: Record<'sphere' | 'graticule' | 'land' | 'borders', readonly ProjectedRun[]>,
	size: Size,
) => {
	const rim = coverageOf(strokeQuads(drawing.sphere, 2), size)
	const sphere = coverageOf(
		drawing.sphere.map((x) => x.points),
		size,
	)
	const graticule = coverageOf(strokeQuads(drawing.graticule, 1), size)
	const land = coverageOf(
		drawing.land.map((x) => x.points),
		size,
	)
	const borders = coverageOf(strokeQuads(drawing.borders, 0.5), size)
	return rim.map((_, i) => {
		const filled = over(over(0, 1, 0.35 * (rim[i] ?? 0)), BASE, sphere[i] ?? 0)
		const lined = over(over(filled, 1, 0.1 * (graticule[i] ?? 0)), 0.22 + 0.78 * BASE, land[i] ?? 0)
		return over(lined, BASE, borders[i] ?? 0)
	})
}

/** Of the regions of pixels whose ink changed `floor` or more, eight neighbors joined, the one changing the most: its summed change, and its most changed pixel */
export const changedRegion = (a: Float32Array, b: Float32Array, [width, height]: Size, floor: number) => {
	const change = a.map((ink, i) => Math.abs(ink - (b[i] ?? 0)))
	const queue = new Int32Array(change.length)
	const seen = new Uint8Array(change.length)
	let [largest, length] = [{ mass: 0, x: 0, y: 0 }, 0]
	const visit = (at: number) => {
		if (seen[at] === 1 || (change[at] ?? 0) < floor) return
		seen[at] = 1
		queue[length++] = at
	}
	// An index loop: entries() over the 576k pixels ran this at 9 ms, this loop at 4.6
	for (let start = 0; start < change.length; start++) {
		if (seen[start] === 1 || (change[start] ?? 0) < floor) continue
		length = 0
		visit(start)
		let [mass, peak] = [0, start]
		for (let head = 0; head < length; head++) {
			const at = queue[head] ?? 0
			const [x, y] = [at % width, Math.floor(at / width)]
			mass += change[at] ?? 0
			if ((change[at] ?? 0) > (change[peak] ?? 0)) peak = at
			for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++)
				for (let column = Math.max(0, x - 1); column <= Math.min(width - 1, x + 1); column++)
					visit(row * width + column)
		}
		if (mass > largest.mass) largest = { mass, x: peak % width, y: Math.floor(peak / width) }
	}
	return largest
}

/** The largest change in ink any pixel sees between two drawings' inks, and where */
export const inkChange = (a: Float32Array, b: Float32Array, [width]: Size) => {
	let [ink, at] = [0, 0]
	for (const [i, element] of a.entries()) {
		const change = Math.abs(element - (b[i] ?? 0))
		if (change > ink) [ink, at] = [change, i]
	}
	return { ink, x: at % width, y: Math.floor(at / width) }
}
