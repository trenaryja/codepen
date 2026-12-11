type Size = readonly [number, number]
/** A drawing's runs, their points in any numeric array: the bench's lined-up copies are typed */
type Run = { points: ArrayLike<number>; closed: boolean }

/**
 * Rasterizes closed rings into the share of each pixel they cover, overlaps adding up to full
 * - hot loop of the bench's end and pop checks: scalars and typed arrays only, one allocation per layer
 * - `ring` takes flat x, y pairs closed back to their start; `coverage` reads the shares, row by row at `stride`
 */
const rasterOf = ([width, height]: Size) => {
	// One column past the stage, and one more: a line along its right edge still writes the column after it
	const stride = width + 2
	const deltas = new Float32Array(stride * height)
	// Rows no line reaches hold nothing, so their winding stays 0
	let [firstRow, lastRow] = [height, -1]
	/** Adds line a→b, all within x 0 to width, as signed area: a running sum along each row then reads its winding (font-rs's accumulation) */
	const addInside = (x0: number, y0: number, x1: number, y1: number) => {
		if (y0 === y1) return
		const down = y0 < y1
		const sign = down ? 1 : -1
		const top = down ? y0 : y1
		const bottom = down ? y1 : y0
		const rowFrom = Math.max(0, Math.floor(top))
		const rowTo = Math.min(height, Math.ceil(bottom))
		if (rowFrom < firstRow) firstRow = rowFrom
		if (rowTo - 1 > lastRow) lastRow = rowTo - 1
		for (let row = rowFrom; row < rowTo; row++) {
			const rowTop = Math.max(row, top)
			const rowBottom = Math.min(row + 1, bottom)
			const rise = (rowBottom - rowTop) * sign
			const xa = x0 + ((x1 - x0) * (rowTop - y0)) / (y1 - y0)
			const xb = x0 + ((x1 - x0) * (rowBottom - y0)) / (y1 - y0)
			const left = Math.min(xa, xb)
			const right = Math.max(xa, xb)
			const first = Math.floor(left)
			const last = Math.max(first, Math.ceil(right) - 1)
			const base = row * stride
			for (let column = first; column <= last; column++) {
				const from = Math.max(column, left)
				const to = Math.min(column + 1, right)
				const piece = right > left ? (rise * (to - from)) / (right - left) : rise
				// The share of this column's piece lying right of the line
				const rightOfLine = column + 1 - (from + to) / 2
				const at = base + column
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
	return {
		addLine,
		/** Adds a ring of flat x, y pairs, each point joined to the next and the last to the first */
		ring: (ring: ArrayLike<number>) => {
			for (let i = 0; i < ring.length; i += 2) {
				const next = (i + 2) % ring.length
				addLine(ring[i] ?? 0, ring[i + 1] ?? 0, ring[next] ?? 0, ring[next + 1] ?? 0)
			}
		},
		/** Each pixel's share, read from the winding summed along its row and overwritten in place, at `stride` per row */
		coverage: () => {
			for (let row = Math.max(0, firstRow); row <= lastRow; row++) {
				let winding = 0
				const base = row * stride
				for (let column = 0; column < width; column++) {
					winding += deltas[base + column] ?? 0
					deltas[base + column] = Math.min(1, Math.abs(winding))
				}
			}
			return { shares: deltas, stride }
		},
	}
}

/** Share of each pixel `rings` cover, as flat x, y pairs each closed back to its start, overlaps adding up to full */
const coverageOf = (rings: readonly ArrayLike<number>[], size: Size) => {
	const raster = rasterOf(size)
	for (const ring of rings) raster.ring(ring)
	return raster.coverage()
}

/**
 * Share of each pixel the runs' segments cover as strokes `width` wide, all wound one way so where two segments overlap they add
 * - each segment is a quad: half the width to either side, a quarter turn clockwise from the segment on screen
 */
const strokeCoverage = (runs: readonly Run[], width: number, size: Size) => {
	const raster = rasterOf(size)
	for (const { points, closed } of runs) {
		const length = points.length
		// A closed run's line runs on to its first point
		const total = closed ? length + 2 : length
		const at = (k: number) => points[k < length ? k : k - length] ?? 0
		for (let i = 2; i < total; i += 2) {
			const [ax, ay, bx, by] = [at(i - 2), at(i - 1), at(i), at(i + 1)]
			const segment = Math.hypot(bx - ax, by - ay)
			if (!(segment > 0)) continue
			const dx = ((ay - by) / segment) * (width / 2)
			const dy = ((bx - ax) / segment) * (width / 2)
			const [x0, y0, x1, y1, x2, y2, x3, y3] = [ax - dx, ay - dy, bx - dx, by - dy, bx + dx, by + dy, ax + dx, ay + dy]
			raster.addLine(x0, y0, x1, y1)
			raster.addLine(x1, y1, x2, y2)
			raster.addLine(x2, y2, x3, y3)
			raster.addLine(x3, y3, x0, y0)
		}
	}
	return raster.coverage()
}

/**
 * The share of the sphere's filled pixels that the land fills over them, overlaps counting once; undefined when the sphere fills none
 * - read from the winding as the pen fills it, and only over the sphere: a ring's own area reads a self-crossing ring as more than it fills, and land drawn past a notched outline would read a map more than all land (Ginzburg IX → Interrupted sinusoidal, Both before, 1.08 at t = 0.8)
 */
export const landShareOf = (drawing: Record<'sphere' | 'land', readonly Run[]>, size: Size) => {
	const filled = (runs: readonly Run[]) =>
		coverageOf(
			runs.map((x) => x.points),
			size,
		)
	const [sphere, land] = [filled(drawing.sphere), filled(drawing.land)]
	let [over, under] = [0, 0]
	for (let row = 0; row < size[1]; row++)
		for (let column = 0; column < size[0]; column++) {
			const at = row * sphere.stride + column
			const base = sphere.shares[at] ?? 0
			over += Math.min(base, land.shares[at] ?? 0)
			under += base
		}
	return under > 0 ? over / under : undefined
}

/** Share of the text color base-200 mixes in, against the page */
const BASE = 0.05
const over = (under: number, color: number, alpha: number) => under * (1 - alpha) + color * alpha

/**
 * Share of the text color each pixel of a drawing shows, painted as the pen paints it (style.css)
 * - rim 2 px at 35% under the sphere's base-200 fill, graticule 1 px at 10%, land 22% over base-200, borders 0.5 px of base-200
 * - doubled strokes, a seam's two sides or a quad's corner over its neighbor's, read up to twice their coverage
 */
export const inkOf = (drawing: Record<'sphere' | 'graticule' | 'land' | 'borders', readonly Run[]>, size: Size) => {
	const rim = strokeCoverage(drawing.sphere, 2, size)
	const sphere = coverageOf(
		drawing.sphere.map((x) => x.points),
		size,
	)
	const graticule = strokeCoverage(drawing.graticule, 1, size)
	const land = coverageOf(
		drawing.land.map((x) => x.points),
		size,
	)
	const borders = strokeCoverage(drawing.borders, 0.5, size)
	const [width, height] = size
	const ink = new Float32Array(width * height)
	const landMix = 0.22 + 0.78 * BASE
	for (let row = 0; row < height; row++) {
		const at = row * width
		const base = row * rim.stride
		for (let column = 0; column < width; column++) {
			const i = base + column
			// A layer sharing nothing leaves the pixel as it was, exactly: `over` with alpha 0 is the under color times 1, plus 0
			const r = rim.shares[i] ?? 0
			const g = graticule.shares[i] ?? 0
			const l = land.shares[i] ?? 0
			const b = borders.shares[i] ?? 0
			let value = over(r === 0 ? 0 : over(0, 1, 0.35 * r), BASE, sphere.shares[i] ?? 0)
			if (g !== 0) value = over(value, 1, 0.1 * g)
			if (l !== 0) value = over(value, landMix, l)
			ink[at + column] = b === 0 ? value : over(value, BASE, b)
		}
	}
	return ink
}

/** Of the regions of pixels whose ink changed `floor` or more, eight neighbors joined, the one changing the most: its summed change, and its most changed pixel */
export const changedRegion = (a: Float32Array, b: Float32Array, [width, height]: Size, floor: number) => {
	const length = a.length
	const change = new Float32Array(length)
	for (let i = 0; i < length; i++) change[i] = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
	const queue = new Int32Array(length)
	const seen = new Uint8Array(length)
	let queued = 0
	/** Queues each neighbor of pixel `at` changed `floor` or more that no region has taken yet */
	const takeAround = (at: number) => {
		const x = at % width
		const y = (at - x) / width
		for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++)
			for (let near = row * width + Math.max(0, x - 1); near <= row * width + Math.min(width - 1, x + 1); near++) {
				if (seen[near] === 1 || (change[near] ?? 0) < floor) continue
				seen[near] = 1
				queue[queued++] = near
			}
	}
	/** The region `start` opens: its summed change and its most changed pixel */
	const grow = (start: number) => {
		seen[start] = 1
		queue[0] = start
		queued = 1
		let [mass, peak] = [0, start]
		for (let head = 0; head < queued; head++) {
			const at = queue[head] ?? 0
			mass += change[at] ?? 0
			if ((change[at] ?? 0) > (change[peak] ?? 0)) peak = at
			takeAround(at)
		}
		return { mass, peak }
	}
	let largest = { mass: 0, x: 0, y: 0 }
	for (let start = 0; start < length; start++) {
		if ((change[start] ?? 0) < floor || seen[start] === 1) continue
		const { mass, peak } = grow(start)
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
