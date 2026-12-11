import { type GeoProjection, geoInterpolate, geoStream } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { DEGREES } from '../../utils/rotation.utils'
import { type Point, jacobianAt } from './GeoMap.utils'

export type ProjectionDiagnosis = {
	/** Screen quads of grid cells drawn mirror-image to the rest: the map folds over itself there */
	folds: Point[][]
	/** Screen quads of grid cells lying on another, non-neighbor cell: lobes lap over each other there */
	overlaps: Point[][]
	/** Screen jumps inside unclipped grid edges, as the clip draws the arc: the raw tears there and fills draw a stripe across the gap. A point the clip places across a cut from the line it ends is no tear, the line is drawn whole */
	tears: Point[][]
	/** Stage px² the folded cells draw, as the local scale the projection draws them at says: how much of the map is mirror-imaged */
	foldArea: number
	/** Stage px² the lapping cells draw, both the lapping and the lapped */
	overlapArea: number
	/** Stage px² the polygon through the four corners of each cell with a torn edge covers: the stripe a fill draws across the gap */
	tearArea: number
	/** Share of the sphere's area drawn unclipped, untorn, right way round and uncovered, judged by grid cell */
	coverage: number
	/** Share of the sphere's area whose grid cells have all four corners unclipped, whatever way round or torn they draw */
	shown: number
}

const STEP = 10
/** Off round meridians, so no grid edge lies along a cut at a round longitude and flickers from side to side */
const LONGITUDES = R.range(0, 360 / STEP).map((i) => -180 + 1 / Math.PI + i * STEP)
const LATITUDES = R.range(0, 180 / STEP + 1).map((i) => -90 + i * STEP)
/** Degrees either side of a cell's center the local orientation is sampled at */
const NUDGE = 0.01
/** A cell drawn this many px² or smaller has collapsed (a clamp or a pin) and counts neither way round */
const FLAT_AREA = 1
const SAMPLES = R.range(0, 5).map((k) => k / 4)
/** A sample gap this wide is checked for a jump */
const SUSPECT_PX = 12
/** Halvings a gap survives if it's a jump; at 10, an edge grazing a pole line (Natural Earth's) still read as one */
const BISECTIONS = 24
const JUMP_PX = 4
/**
 * Buckets per side of the drawn extent that cells are binned in to find overlaps; any count finds the same ones
 * - never a size in px: a frame zoomed 1400× binned each cell into millions of buckets, and diagnosis outgrew 4 GB
 */
const BUCKETS = 32

/** Area of a polygon through `points` in order, closed by a chord as SVG fills it */
const polygonArea = (points: readonly Point[]) =>
	Math.abs(
		R.sumBy(points, ([x0, y0], k) => {
			const [x1, y1] = points[(k + 1) % points.length] ?? [x0, y0]
			return x0 * y1 - x1 * y0
		}),
	) / 2

const distance = ([x0, y0]: Point, [x1, y1]: Point) => Math.hypot(x1 - x0, y1 - y0)

/** Whether a point lies inside a polygon, by counting edge crossings of a ray */
const inside = ([x, y]: Point, polygon: readonly Point[]) =>
	polygon.reduce((odd, [x0, y0], k) => {
		const [x1, y1] = polygon[(k + 1) % polygon.length] ?? [x0, y0]
		return y0 > y !== y1 > y && x < x0 + ((y - y0) * (x1 - x0)) / (y1 - y0) ? !odd : odd
	}, false)

type Cell = { column: number; row: number; quad: Point[] }

const eastOf = <T>(columns: T[][], i: number) => columns[(i + 1) % columns.length] ?? []

/** Cells whose center lands inside a non-neighbor's quad, and the cells they land in */
const overlapping = <T extends Cell>(cells: readonly T[]) => {
	const found = new Set<T>()
	const [xs, ys] = [
		cells.flatMap((cell) => cell.quad.map(([x]) => x)),
		cells.flatMap((cell) => cell.quad.map(([, y]) => y)),
	]
	const [left, top] = [Math.min(...xs), Math.min(...ys)]
	const size = Math.max(Math.max(...xs) - left, Math.max(...ys) - top) / BUCKETS
	if (!cells.length || !size) return found
	const [column, row] = [(x: number) => Math.floor((x - left) / size), (y: number) => Math.floor((y - top) / size)]
	const bucket = (i: number, j: number) => i * (BUCKETS + 1) + j
	const buckets = new Map<number, T[]>()
	for (const cell of cells) {
		const [quadXs, quadYs] = [cell.quad.map(([x]) => x), cell.quad.map(([, y]) => y)]
		for (let i = column(Math.min(...quadXs)); i <= column(Math.max(...quadXs)); i++)
			for (let j = row(Math.min(...quadYs)); j <= row(Math.max(...quadYs)); j++) {
				const members = buckets.get(bucket(i, j))
				if (members) members.push(cell)
				else buckets.set(bucket(i, j), [cell])
			}
	}
	for (const cell of cells) {
		const center: Point = [R.meanBy(cell.quad, ([x]) => x), R.meanBy(cell.quad, ([, y]) => y)]
		for (const other of buckets.get(bucket(column(center[0]), row(center[1]))) ?? []) {
			const columns = Math.abs(cell.column - other.column)
			const neighbor = Math.min(columns, LONGITUDES.length - columns) <= 1 && Math.abs(cell.row - other.row) <= 1
			if (neighbor || !inside(center, other.quad)) continue
			found.add(cell)
			found.add(other)
		}
	}
	return found
}

/** Streams a geographic grid through the projection, clip and all, and reads tears and folds off the screen output */
export const diagnoseProjection = (projection: GeoProjection): ProjectionDiagnosis => {
	let pieces: Point[][] = []
	const stream = projection.stream({
		point: (x, y) => void pieces.at(-1)?.push([x, y]),
		lineStart: () => void pieces.push([]),
		lineEnd: () => {},
		polygonStart: () => {},
		polygonEnd: () => {},
		sphere: () => {},
	})
	const tears: Point[][] = []
	/** Grid edges, by name, whose arc jumps */
	const torn = new Set<string>()
	/** The jump between two fractions of an arc, narrowed by bisection of where the projection puts them; none when the gap closes or the jump sits on an end (a singular point such as a pole, not a tear) */
	const jumpIn = (along: (fraction: number) => Point, from: number, to: number) => {
		let [low, high] = [from, to]
		let [lowPoint, highPoint] = [projection(along(low)), projection(along(high))]
		for (let i = 0; i < BISECTIONS && lowPoint && highPoint; i++) {
			const mid = (low + high) / 2
			const midpoint = projection(along(mid))
			if (!midpoint) return
			if (distance(lowPoint, midpoint) > distance(midpoint, highPoint)) [high, highPoint] = [mid, midpoint]
			else [low, lowPoint] = [mid, midpoint]
		}
		if (!lowPoint || !highPoint || low === 0 || high === 1 || distance(lowPoint, highPoint) < JUMP_PX) return
		return { points: [lowPoint, highPoint], low, high }
	}
	/**
	 * Where the clip draws the end of the arc `from` → `along(fraction)`: the last point of the arc streamed as a line
	 * - not `projection(point)`, which can put a point within a hair of a cut on the other side of the map from the line that ends there; the map is drawn as lines and polygons, never as points
	 */
	const drawnAt = (from: Point, along: (fraction: number) => Point, fraction: number) => {
		pieces = []
		geoStream({ type: 'LineString', coordinates: [from, along(fraction)] }, stream)
		return fraction ? (pieces.length === 1 ? pieces[0]?.at(-1) : undefined) : projection(from)
	}
	/** Whether the arc between two visible grid points draws as one piece without a jump; jumps the drawn arc shows are logged as tears */
	const whole = (from: Point, to: Point, edge: string) => {
		pieces = []
		geoStream({ type: 'LineString', coordinates: [from, to] }, stream)
		if (pieces.length !== 1) return false
		const along = geoInterpolate(from, to)
		const screen = SAMPLES.map((fraction) => projection(along(fraction)))
		const jumps = SAMPLES.slice(1).flatMap((fraction, k) => {
			const [a, b] = [screen[k], screen[k + 1]]
			if (!a || !b || distance(a, b) < SUSPECT_PX) return []
			return R.filter([jumpIn(along, SAMPLES[k] ?? 0, fraction)], R.isTruthy)
		})
		// A jump the arc drawn through its points doesn't show is a point the clip placed across a cut from its line: the drawn arc is whole, and the cell isn't judged
		const drawn = jumps.filter(({ low, high }) => {
			const [lowPoint, highPoint] = [drawnAt(from, along, low), drawnAt(from, along, high)]
			return lowPoint && highPoint && distance(lowPoint, highPoint) >= JUMP_PX
		})
		tears.push(...drawn.map(({ points }) => points))
		if (drawn.length) torn.add(edge)
		return !jumps.length
	}
	const grid = LONGITUDES.map((longitude) => LATITUDES.map((latitude): Point => [longitude, latitude]))
	const corners = grid.map((column) =>
		column.map(([longitude, latitude]) => {
			pieces = [[]]
			stream.point(longitude, latitude)
			return pieces[0]?.[0]
		}),
	)
	const visible = (i: number, j: number) => corners[i]?.[j] !== undefined
	const meridians = grid.map((column, i) =>
		column
			.slice(1)
			.map((point, j) => visible(i, j) && visible(i, j + 1) && whole(column[j] ?? point, point, `m${i},${j}`)),
	)
	const parallels = grid.map((column, i) =>
		column.map(
			(point, j) =>
				Math.abs(point[1]) === 90 ||
				(visible(i, j) && visible((i + 1) % grid.length, j) && whole(point, eastOf(grid, i)[j] ?? point, `p${i},${j}`)),
		),
	)
	/** Signed screen area the projection draws a cell at, from its orientation at the center */
	const areaAt = (center: Point) => {
		const area = (jacobianAt((x, y) => projection([x, y]), center, NUDGE) * STEP * STEP) / (4 * NUDGE * NUDGE)
		return Math.abs(area) > FLAT_AREA ? area : 0
	}
	const cells = grid.flatMap((column, i) =>
		column.slice(1).map(([longitude, latitude], j) => {
			const cell = {
				column: i,
				row: j,
				weight: Math.sin(latitude / DEGREES) - Math.sin((latitude - STEP) / DEGREES),
			}
			const intact = parallels[i]?.[j] && eastOf(meridians, i)[j] && parallels[i][j + 1] && meridians[i]?.[j]
			const quad = R.filter(
				[corners[i]?.[j], eastOf(corners, i)[j], eastOf(corners, i)[j + 1], corners[i]?.[j + 1]],
				R.isDefined,
			)
			const shown = quad.length === 4
			const stripe = [`p${i},${j}`, `p${i},${j + 1}`, `m${i},${j}`, `m${(i + 1) % grid.length},${j}`].some((edge) =>
				torn.has(edge),
			)
				? polygonArea(quad)
				: 0
			if (!intact || !shown) return { ...cell, shown, quad: [], area: 0, stripe }
			return { ...cell, shown, quad, area: areaAt([longitude + STEP / 2, latitude - STEP / 2]), stripe }
		}),
	)
	const sign = Math.sign(R.sumBy(cells, (cell) => Math.sign(cell.area))) || 1
	const [folded, drawn] = R.partition(
		cells.filter((cell) => cell.area),
		(cell) => cell.area * sign < 0,
	)
	const covered = overlapping(drawn)
	const total = R.sumBy(cells, (cell) => cell.weight)
	return {
		shown:
			R.sumBy(
				cells.filter((cell) => cell.shown),
				(cell) => cell.weight,
			) / total,
		foldArea: R.sumBy(folded, (cell) => Math.abs(cell.area)),
		overlapArea: R.sumBy([...covered], (cell) => Math.abs(cell.area)),
		tearArea: R.sumBy(cells, (cell) => cell.stripe),
		folds: folded.map((cell) => cell.quad),
		overlaps: [...covered].map((cell) => cell.quad),
		tears,
		coverage:
			R.sumBy(
				drawn.filter((cell) => !covered.has(cell)),
				(cell) => cell.weight,
			) / total,
	}
}
