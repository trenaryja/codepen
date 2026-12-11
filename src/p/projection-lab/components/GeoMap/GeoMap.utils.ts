import { geoInterpolate } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { DEGREES } from '../../utils/rotation.utils'

/** Mutable, as d3's tuple params require; ui's `Point` is readonly */
export type Point = [number, number]
/** A closed ring of [longitude, latitude] degrees, interior on the right */
export type Ring = Point[]

/** Radians each step of a `reachAlong` walk covers before it bisects */
const WALK_STEP = Math.PI / 36

/** How far out from 0, up to `limit`, a walk gets before `stops` first holds and still holds `past` further on */
export const reachAlong = (stops: (distance: number) => boolean, limit: number, past = 0) => {
	const lasts = (distance: number) => stops(distance) && (!past || stops(Math.min(limit, distance + past)))
	// Half a step off round degrees, where seams lie: a sample on one read a fold across it, cutting Butterfly -> Transverse Mercator 136 px short of its end
	const samples = [...R.range(0, Math.ceil(limit / WALK_STEP - 0.5)).map((n) => (n + 0.5) * WALK_STEP), limit]
	const index = samples.findIndex(lasts)
	if (index === -1) return limit
	let [inside, outside] = [samples[index - 1] ?? 0, samples[index] ?? limit]
	for (let i = 0; i < 12; i++) {
		const mid = (inside + outside) / 2
		if (lasts(mid)) outside = mid
		else inside = mid
	}
	return inside
}

/** Signed area `project` stretches a cell 2h across at `point` to: its sign flips where a map folds over itself, NaN off the map */
export const jacobianAt = (
	project: (longitude: number, latitude: number) => readonly [number, number] | null,
	[x, y]: readonly [number, number],
	h: number,
) => {
	const [east, west, north, south] = [project(x + h, y), project(x - h, y), project(x, y + h), project(x, y - h)]
	if (!east || !west || !north || !south) return NaN
	return (east[0] - west[0]) * (north[1] - south[1]) - (east[1] - west[1]) * (north[0] - south[0])
}

const EDGE_STEP = 2
/** Degrees of longitude per edge: near a pole, where a parallel's arc vanishes, a wider edge bows toward it, and 90° scalloped Contour's Orthographic -> Mercator polar edge; 30° leaves under a pixel */
const SPAN_STEP = 30

/** Extra vertices every EDGE_STEP° of arc along a parallel, and every SPAN_STEP° of longitude, so great-circle edges keep to straight lines in longitude and latitude */
export const densified = (ring: Ring) =>
	ring.flatMap((point, i) => {
		const next = ring[i + 1]
		if (!next) return [point]
		const span = Math.abs(next[0] - point[0])
		const arc = span * Math.cos((point[1] + next[1]) / 2 / DEGREES)
		const steps = Math.max(1, Math.ceil(span / SPAN_STEP), Math.ceil(arc / EDGE_STEP))
		return R.range(0, steps).map((k): Point => [
			point[0] + ((next[0] - point[0]) * k) / steps,
			point[1] + ((next[1] - point[1]) * k) / steps,
		])
	})

export type Vector = readonly [number, number, number]
export const cartesian = ([longitude, latitude]: Point): Vector => {
	const [lambda, phi] = [longitude / DEGREES, latitude / DEGREES]
	return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)]
}
export const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vector, b: Vector): Vector => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
]
/** `a` times `by` plus `b` times `andBy` */
const mixed = (a: Vector, by: number, b: Vector, andBy: number): Vector => [
	a[0] * by + b[0] * andBy,
	a[1] * by + b[1] * andBy,
	a[2] * by + b[2] * andBy,
]
const spherical = ([x, y, z]: Vector): Point => [Math.atan2(y, x) * DEGREES, Math.atan2(z, Math.hypot(x, y)) * DEGREES]

/**
 * `ring` with each vertex `distance` radians of longitude into its interior along its corner's bisector, so points the ring touches more than once come apart
 * - of longitude, not of arc: raws read longitude and latitude, and a slit as wide on the sphere sweeps the longitudes near a pole that a raw drawing it as a line spreads across its map
 * - a vertex another shares stays put: where two slits meet tip to tip, as Interrupted sinusoidal's do on its equator, each moved a slit's width along its own side, the two lengthened through each other, and a ring crossing itself there by less than ~1e-4 rad made the polygon clip keep nothing: a blend's land vanished and its outline filled solid (Ginzburg IX → Interrupted sinusoidal, t = 0.525-0.825 turning first)
 */
export const insetRing = (ring: Ring, distance: number) => {
	const open = ring.filter((point, i) => !R.isDeepEqual(point, ring[i - 1])).slice(0, -1)
	const moved = open.map((point, i): Point => {
		if (open.some((other, j) => j !== i && R.isDeepEqual(other, point))) return point
		const vertex = cartesian(point)
		const [previous, next] = [cartesian(open.at(i - 1) ?? point), cartesian(open[(i + 1) % open.length] ?? point)]
		// Toward the previous vertex, and a quarter turn counterclockwise from it seen from outside
		const along = mixed(previous, 1, vertex, -dot(previous, vertex))
		const across = cross(vertex, along)
		const length = Math.hypot(...along)
		if (length < 1e-12) return point
		// Interior on the right: the corner sweeps clockwise from the next edge back to the previous; a notch's tip, both edges leaving one way, sweeps a full turn
		const half = ((Math.atan2(dot(next, across), dot(next, along)) + 2 * Math.PI) % (2 * Math.PI)) / 2 || Math.PI
		const inward = mixed(along, Math.cos(half) / length, across, Math.sin(half) / length)
		const arc = distance * Math.cos(point[1] / DEGREES)
		return spherical(mixed(vertex, Math.cos(arc), inward, Math.sin(arc)))
	})
	return [...moved, ...moved.slice(0, 1)]
}

/**
 * Where each vertex of `rings`, bands narrower than their edges, meets the others across its band, ring by ring: each linked to its nearest, every vertex so linked meeting at their middle
 * - a band's two sides vertex by vertex, in one ring or two; at Berghaus's back point, all five arms
 */
export const bandMiddles = (rings: readonly Ring[]) => {
	const vectors = rings.flatMap((ring) => ring.slice(0, -1).map(cartesian))
	const group = vectors.map((_, i) => i)
	const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i] ?? i)))
	for (const [i, vertex] of vectors.entries()) {
		const others = R.range(0, vectors.length).filter((j) => j !== i)
		const nearest = R.firstBy(others, [(j) => dot(vertex, vectors[j] ?? vertex), 'desc'])
		if (nearest !== undefined) group[root(i)] = root(nearest)
	}
	const origin: Vector = [0, 0, 0]
	const middles = new Map(
		[...Map.groupBy(vectors.keys(), root)].map(([key, members]) => [
			key,
			spherical(members.reduce((sum, i) => mixed(sum, 1, vectors[i] ?? origin, 1), origin)),
		]),
	)
	const all = vectors.map((vertex, i) => middles.get(root(i)) ?? spherical(vertex))
	const starts = rings.map((_, r) => R.sumBy(rings.slice(0, r), (ring) => ring.length - 1))
	return rings.map((ring, r) => all.slice(starts[r], (starts[r] ?? 0) + ring.length - 1))
}

/** `ring` with each vertex moved `by` of the way, 0 → 1, along the great circle to its band's middle in `middles`: at 1 each band is the line down its middle, its sides bit-identical */
export const narrowed = (ring: Ring, middles: readonly Point[], by: number) => {
	if (!by) return ring
	const moved = middles.map((middle, i) => geoInterpolate(ring[i] ?? middle, middle)(by))
	return [...moved, ...moved.slice(0, 1)]
}

/** The ends of the great-circle edge `from` → `to` moved `distance` radians to its left, seen from outside the sphere */
export const leftOf = (from: Point, to: Point, distance: number) => {
	const [start, end] = [cartesian(from), cartesian(to)]
	const normal = cross(start, end)
	const length = Math.hypot(...normal)
	const moved = (vector: Vector) => spherical(mixed(vector, Math.cos(distance), normal, Math.sin(distance) / length))
	return [moved(start), moved(end)] as const
}

/** `ring` with a vertex on each pole an edge passes within `distance` radians of, at the longitude it passes */
export const overPoles = (ring: Ring, distance: number) =>
	ring.flatMap((point, i) => {
		const next = ring[i + 1]
		if (!next) return [point]
		const [start, end] = [cartesian(point), cartesian(next)]
		const normal = cross(start, end)
		const length = Math.hypot(...normal)
		if (length < 1e-12 || Math.abs(normal[2]) / length >= Math.sin(distance)) return [point]
		const poles = [1, -1].flatMap((side): Point[] => {
			// The point of the edge's great circle nearest the pole, unnormalized
			const nearest = mixed([0, 0, side], 1, normal, (-side * normal[2]) / length ** 2)
			const between = dot(cross(start, nearest), normal) >= 0 && dot(cross(nearest, end), normal) >= 0
			return between ? [[spherical(nearest)[0], side * 90]] : []
		})
		return [point, ...poles]
	})

/** `point` moved `distance` radians off any edge of `rings` it lies nearer than that to, onto the interior side of the first edge in ring order on that edge's great circle, so a line along a cut keeps to one side end to end */
export const offEdges = (rings: readonly Ring[], distance: number) => {
	const nearEnd = Math.cos(distance)
	// A pole stays an end, as overPoles marks it: run straight on over it, Dodecahedral's cut moved points along Ginzburg IX's pole line, 2 px
	const runsOn = ({ a, b }: { a?: { normal: Vector }; b?: { normal: Vector; start: Vector } }) =>
		!!a && !!b && dot(a.normal, b.normal) > 1 - 1e-9 && Math.abs(b.start[2]) < 1 - 1e-12
	const planes = rings.flatMap((ring) => {
		const spans = ring.slice(1).flatMap((point, i) => {
			const [start, end] = [cartesian(ring[i] ?? point), cartesian(point)]
			const normal = cross(start, end)
			const length = Math.hypot(...normal)
			return length < 1e-12 ? [] : { start, end, normal: mixed(normal, 1 / length, normal, 0) }
		})
		const closed = R.isDeepEqual(ring[0], ring.at(-1))
		// A vertex the cut runs straight on through is no end: Ginzburg IX's antimeridian on the equator, reached by probes, dropped a meridian along it back onto the seam, 5 px lost on Waterman
		return spans.map((span, k) => ({
			...span,
			startZone: runsOn({ a: spans[k - 1] ?? (closed ? spans.at(-1) : undefined), b: span }) ? Infinity : nearEnd,
			endZone: runsOn({ a: span, b: spans[k + 1] ?? (closed ? spans[0] : undefined) }) ? Infinity : nearEnd,
		}))
	})
	// A slit's two halves face opposite ways: a coarse meridian along one, its vertices sent to both, crossed the slit's inset band at a shallow angle and lost a third of its length
	const edges = planes.map((edge) => ({
		...edge,
		side: planes.find(({ normal }) => Math.abs(dot(normal, edge.normal)) > 1 - 1e-9)?.normal ?? edge.normal,
	}))
	const move = (point: Point) => {
		const vector = cartesian(point)
		const edge = edges.find(
			({ start, end, normal, startZone, endZone }) =>
				Math.abs(dot(normal, vector)) < distance &&
				// Every cut meridian passes that close to a pole: moving a point there swung a line 90° along Mercator's top
				dot(start, vector) < startZone &&
				dot(end, vector) < endZone &&
				dot(cross(start, vector), normal) >= 0 &&
				dot(cross(vector, end), normal) >= 0,
		)
		if (!edge) return point
		const onto = mixed(vector, 1, edge.side, -dot(edge.side, vector))
		// Interior on the right, opposite the normal
		return spherical(mixed(onto, Math.cos(distance) / Math.hypot(...onto), edge.side, -Math.sin(distance)))
	}
	/** Radians of each edge outside its end zones: none, and it moves no point */
	const reaches = planes.map(
		({ start, end, startZone, endZone }) =>
			Math.acos(R.clamp(dot(start, end), { min: -1, max: 1 })) -
			[startZone, endZone].filter(Number.isFinite).length * distance,
	)
	const movable = planes.filter((_, i) => (reaches[i] ?? 0) > 0)
	/** Degrees an arc runs to reach past the end zones of the shortest edge that moves points */
	const shortest = Math.min(...reaches.filter((reach) => reach > 0)) * DEGREES
	const near = Math.sin(distance)
	/**
	 * Points of the arc `from` → `to` where an edge it runs along starts, halves and ends, so a stretch the move shifts with neither end of the arc in it lies between two
	 * - d3 draws a meridian as 90° segments, both ends off Deltoidal's slit along 108°: the move saw neither, its own clip lost the 21° along the slit that blends kept, ink 0.089
	 */
	const probes = (from: Point, to: Point) => {
		const turn = Math.abs(to[0] - from[0]) % 360
		// Along a parallel, then a meridian: never shorter than the arc
		if (Math.abs(to[1] - from[1]) + Math.min(turn, 360 - turn) < shortest) return []
		const [a, b] = [cartesian(from), cartesian(to)]
		const normal = cross(a, b)
		const length = Math.hypot(...normal)
		if (length < 1e-12) return []
		const onArc = (vector: Vector) => {
			const onto = mixed(vector, 1, normal, -dot(normal, vector) / length ** 2)
			return dot(cross(a, onto), normal) >= 0 && dot(cross(onto, b), normal) >= 0 ? [spherical(onto)] : []
		}
		return movable.flatMap(({ start, end }) =>
			Math.max(Math.abs(dot(normal, start)), Math.abs(dot(normal, end))) < near * length
				? [start, mixed(start, 1, end, 1), end].flatMap(onArc)
				: [],
		)
	}
	return Object.assign(move, { probes })
}

/** `point` moved `distance` radians inside the circle `radius` round `center` when nearer its rim than that, so a line along the rim keeps inside it end to end */
export const offRim = (center: Point, radius: number, distance: number) => {
	const middle = cartesian(center)
	return (point: Point) => {
		const vector = cartesian(point)
		const along = dot(middle, vector)
		if (Math.abs(Math.acos(R.clamp(along, { min: -1, max: 1 })) - radius) >= distance) return point
		const across = mixed(vector, 1, middle, -along)
		const length = Math.hypot(...across)
		if (length < 1e-12) return point
		return spherical(mixed(middle, Math.cos(radius - distance), across, Math.sin(radius - distance) / length))
	}
}

/** Math.min/max, not R.clamp: hold reads 2-20% and draws 1-7% faster per strategy without its options object, byte-identical over 5 pairs × 8 strategies */
export const clampBetween = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
