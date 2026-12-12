import {
	type GeoProjection,
	type GeoRawProjection,
	type GeoStream,
	geoArea,
	geoContains,
	geoDistance,
	geoInterpolate,
} from 'https://esm.sh/d3-geo'
import { geoClipPolygon } from 'https://esm.sh/d3-geo-polygon'
import * as R from 'https://esm.sh/remeda'
import { DEGREES } from '../../utils/rotation.utils'
import { type Point, type Ring, type Vector, cartesian, cross, dot, leftOf } from './GeoMap.utils'

export type Clip = (stream: GeoStream) => GeoStream

/** Radians d3-geo-polygon's clip merges points and edges within */
export const CLIP_EPSILON = 1e-6

/** Radians through a move that takes degrees: a rotation, or a snap off a cut */
export const viaDegrees = (move: (point: Point) => Point, longitude: number, latitude: number) => {
	const [x, y] = move([longitude * DEGREES, latitude * DEGREES])
	return [x / DEGREES, y / DEGREES] as const
}

/** A stream that hands `point` its points and passes everything else to `sink` */
export const relay = (sink: GeoStream, point: GeoStream['point']): GeoStream => ({
	point,
	lineStart: () => sink.lineStart(),
	lineEnd: () => sink.lineEnd(),
	polygonStart: () => sink.polygonStart(),
	polygonEnd: () => sink.polygonEnd(),
	sphere: () => sink.sphere?.(),
})

/** Radians `moving` splits a segment down to: the piece left converging on a cut's end spans under a tenth of a pixel on the stage */
const SPLIT_FLOOR = 1e-4

/** A point's move in degrees, and where along an arc it may move points with neither of the arc's ends moved */
type Move = ((point: Point) => Point) & { probes?: (from: Point, to: Point) => readonly Point[] }

/** `clip` fed each point moved by each of `moves` in turn first, in degrees; a segment is split along its great circle where which moves move it changes, at its ends or between its probes, so a line along a cut keeps off it to the cut's end */
export const moving =
	(clip: Clip, ...moves: readonly Move[]): Clip =>
	(sink) => {
		/** `mask` holds bit i when moves[i] moved the point */
		type Moved = { point: Point; to: Point; mask: number }
		const clipped = clip(sink)
		let polygon = false
		let line: { first?: Moved; last?: Moved } = {}
		const moved = (point: Point): Moved => {
			let [to, mask, bit] = [point, 0, 1]
			// Not moves.entries(): its iterator measured 38-76 ns a point against 28-37 here, over three moves
			for (const move of moves) {
				const next = move(to)
				if (next[0] !== to[0] || next[1] !== to[1]) [to, mask] = [next, mask | bit]
				bit <<= 1
			}
			return { point, to, mask }
		}
		const emit = ([longitude, latitude]: Point) => clipped.point(longitude / DEGREES, latitude / DEGREES)
		/**
		 * The two points either side of where `move` stops along a segment, so the line bends there instead of slanting from a moved end to a kept one
		 * - d3 draws a meridian as 90° segments: one leaving Interrupted homolosine's cut 10° past its tip, its far end left in place, slanted into the slit and lost 5° of line
		 * - every other halving point lies on the segment: emitting all 580 took Stereographic -> Hammer's own-cuts frame from 45 to 73 ms in the polygon clip
		 * - both ends moved, each by a different end's cut: Ginzburg IX's seam sent a meridian's vertices one way, Cubic's cut along part of it the other, and the line crossed the slit, gone 37° of latitude short of Cubic's end, ink 0.086
		 */
		const split = (from: Moved, to: Moved) => {
			if (from.mask === to.mask) return
			const along = geoInterpolate(from.point, to.point)
			let [low, high] = [0, 1]
			for (let span = geoDistance(from.point, to.point); span >= SPLIT_FLOOR; span /= 2) {
				const middle = (low + high) / 2
				if (moved(along(middle)).mask === from.mask) low = middle
				else high = middle
			}
			if (low > 0) emit(moved(along(low)).to)
			if (high < 1) emit(moved(along(high)).to)
		}
		/** The segment `from` → `to` split wherever which moves move it changes, through each probe that changes it */
		const bridge = (from: Moved, to: Moved) => {
			const probes = moves.flatMap((move) => move.probes?.(from.point, to.point) ?? [])
			let previous = from
			for (const point of R.sortBy(probes, (candidate) => geoDistance(from.point, candidate))) {
				const probe = moved(point)
				if (probe.mask === previous.mask) continue
				split(previous, probe)
				// A probe nothing moves lies on the arc already, and may sit on a cut's vertex: emitted there, the polygon clip lost Deltoidal's meridian from its slit's tip 37° north
				if (probe.mask) emit(probe.to)
				previous = probe
			}
			split(previous, to)
		}
		return {
			...relay(clipped, (longitude, latitude) => {
				const next = moved([longitude * DEGREES, latitude * DEGREES])
				if (line.last) bridge(line.last, next)
				emit(next.to)
				line.first ??= next
				line.last = next
			}),
			lineStart: () => {
				line = {}
				clipped.lineStart()
			},
			// A ring's stream leaves out its closing point
			lineEnd: () => {
				if (polygon && line.first && line.last) bridge(line.last, line.first)
				clipped.lineEnd()
			},
			polygonStart: () => {
				polygon = true
				clipped.polygonStart()
			},
			polygonEnd: () => {
				polygon = false
				clipped.polygonEnd()
			},
		}
	}

/**
 * Radians of arc d3's resampler gets a segment in at most: past 30° it splits one outright, below that only where the segment's midpoint strays off its chord
 * - a blend whose curve crossed its chord at the midpoint drew 22.5° of graticule meridian straight for a frame: Stereographic → Ginzburg IX jumped 2.4 px, ink 0.094
 * - 5°, the widest that cleared all four azimuthal → Ginzburg IX pops (10° left them): 0.6–5.1% more raw calls a frame across five pairs, 2.5° cost 2.9–15.7%
 */
const RESAMPLE_SPAN = 5 / DEGREES
/** d3's resampler's own limits: how deep it splits a segment, and the cosine of the arc past which it always does */
const [MAX_DEPTH, LONG_ARC_COSINE] = [16, Math.cos(Math.PI / 6)]
/** d3-geo's epsilon: its resampler takes a midpoint's mean longitude where |sin latitude| is within it of 1 */
const D3_EPSILON = 1e-6

/**
 * Radians off a pole d3's resampler takes a midpoint at its ends' mean longitude, off their great circle
 * - an end turned 1.6e-4 rad off the frame put its pole and seam there, and the mean crossed the seam: Transverse Mercator → Ginzburg IX, Both, drew a 364 px chord across Ginzburg IX's pole line 8 times at t = 0.9999
 */
const POLAR = Math.acos(1 - D3_EPSILON)

/** Whether the great-circle arc `arc` radians long between points at these latitudes can come within POLAR of a pole */
const nearsPole = (fromLatitude: number, toLatitude: number, arc: number) =>
	Math.abs(fromLatitude + toLatitude) + arc > Math.PI - 2 * POLAR

/**
 * `clip` with each segment it keeps split along its great circle into equal pieces under RESAMPLE_SPAN, a ring's closing one too, before d3 resamples them
 * - pieces that can near a pole split on at their great circle's midpoints until d3 leaves them whole, so its mean-longitude midpoint never draws them
 */
export const spanned =
	(clip: Clip, raw: GeoRawProjection, projection: Pick<GeoProjection, 'scale' | 'precision'>): Clip =>
	(sink) => {
		/** A point on the way to d3's resampler, with where its raw puts it in pixels */
		type Sample = { longitude: number; latitude: number; vector: Vector; x: number; y: number }
		const scale = projection.scale()
		/** d3 splits a segment longer than twice its precision, in pixels squared */
		const longest = 4 * projection.precision() ** 2
		let [polygon, line, started] = [false, false, false]
		let [firstLongitude, firstLatitude, lastLongitude, lastLatitude] = [0, 0, 0, 0]
		const sampleOf = (longitude: number, latitude: number, vector: Vector): Sample => {
			const [x, y] = raw(longitude, latitude)
			return { longitude, latitude, vector, x: x * scale, y: y * scale }
		}
		/** Whether d3 splits the segment `from` → `to` at `middle`: off its chord, near an end of it, or the segment too long an arc */
		const splits = (from: Sample, to: Sample, middle: Sample) => {
			const [dx, dy, dx2, dy2] = [to.x - from.x, to.y - from.y, middle.x - from.x, middle.y - from.y]
			const d2 = dx * dx + dy * dy
			return (
				(dy * dx2 - dx * dy2) ** 2 / d2 > longest / 4 ||
				Math.abs((dx * dx2 + dy * dy2) / d2 - 0.5) > 0.3 ||
				dot(from.vector, to.vector) < LONG_ARC_COSINE
			)
		}
		/** Splits a piece that can near a pole at its great circle's midpoint while d3 would split it, by that midpoint or its own */
		const bisect = (from: Sample, to: Sample, depth: number) => {
			if (!((to.x - from.x) ** 2 + (to.y - from.y) ** 2 > longest) || !depth) return
			const chord = Math.hypot(
				to.vector[0] - from.vector[0],
				to.vector[1] - from.vector[1],
				to.vector[2] - from.vector[2],
			)
			if (!nearsPole(from.latitude, to.latitude, 2 * Math.asin(chord / 2))) return
			const [x, y, z] = [from.vector[0] + to.vector[0], from.vector[1] + to.vector[1], from.vector[2] + to.vector[2]]
			const length = Math.hypot(x, y, z)
			const [vector, latitude]: [Vector, number] = [[x / length, y / length, z / length], Math.asin(z / length)]
			const mean = (from.longitude + to.longitude) / 2
			// On the pole itself, d3's mean longitude
			const middle = sampleOf(Math.hypot(x, y) ? Math.atan2(y, x) : mean, latitude, vector)
			const shortcut = 1 - Math.abs(z / length) < D3_EPSILON ? sampleOf(mean, latitude, vector) : middle
			if (!splits(from, to, middle) && !splits(from, to, shortcut)) return
			bisect(from, middle, depth - 1)
			sink.point(middle.longitude, middle.latitude)
			bisect(middle, to, depth - 1)
		}
		const between = (fromLongitude: number, fromLatitude: number, toLongitude: number, toLatitude: number) => {
			const longitudes = Math.abs(toLongitude - fromLongitude)
			const span = Math.abs(toLatitude - fromLatitude) + Math.min(longitudes, 2 * Math.PI - longitudes)
			const polar = longest > 0 && nearsPole(fromLatitude, toLatitude, span)
			if (span <= RESAMPLE_SPAN && !polar) return
			const [a, b] = [
				cartesian([fromLongitude * DEGREES, fromLatitude * DEGREES]),
				cartesian([toLongitude * DEGREES, toLatitude * DEGREES]),
			]
			const normal = cross(a, b)
			const angle = Math.atan2(Math.hypot(...normal), dot(a, b))
			const pieces = Math.max(1, Math.ceil(angle / RESAMPLE_SPAN))
			// Antipodes lie on no one great circle: d3 splits them as it does
			if ((pieces < 2 && !polar) || Math.PI - angle < 1e-9) return
			const sine = Math.sin(angle)
			let previous = polar ? sampleOf(fromLongitude, fromLatitude, a) : undefined
			for (let i = 1; i <= pieces; i++) {
				const [p, q] = [Math.sin(angle * (1 - i / pieces)) / sine, Math.sin((angle * i) / pieces) / sine]
				const vector: Vector = i < pieces ? [p * a[0] + q * b[0], p * a[1] + q * b[1], p * a[2] + q * b[2]] : b
				const [longitude, latitude] =
					i < pieces
						? [Math.atan2(vector[1], vector[0]), Math.atan2(vector[2], Math.hypot(vector[0], vector[1]))]
						: [toLongitude, toLatitude]
				if (previous) {
					const next = sampleOf(longitude, latitude, vector)
					bisect(previous, next, MAX_DEPTH)
					previous = next
				}
				if (i < pieces) sink.point(longitude, latitude)
			}
		}
		return clip({
			point: (longitude, latitude) => {
				if (started) between(lastLongitude, lastLatitude, longitude, latitude)
				else if (line) [firstLongitude, firstLatitude, started] = [longitude, latitude, true]
				sink.point(longitude, latitude)
				;[lastLongitude, lastLatitude] = [longitude, latitude]
			},
			lineStart: () => {
				;[line, started] = [true, false]
				sink.lineStart()
			},
			lineEnd: () => {
				if (polygon && started) between(lastLongitude, lastLatitude, firstLongitude, firstLatitude)
				;[line, started] = [false, false]
				sink.lineEnd()
			},
			polygonStart: () => {
				polygon = true
				sink.polygonStart()
			},
			polygonEnd: () => {
				polygon = false
				sink.polygonEnd()
			},
			sphere: () => sink.sphere?.(),
		})
	}

/**
 * Radians apart two ring vertices read as one: d3-geo-polygon reads a point within 1e-12 / sin(edge length) of an edge as on it, and nudges a line starting there by up to 100 × 1e-4 rad
 * - the repeated vertex d3's rejoin leaves where a cut ring closes held every point: it swung Azimuthal equidistant's back meridian 2° along its rim at t = 0+, ink 0.07
 */
const STUB = 1e-9

/** Radians a ring vertex may lie off the arc its neighbors span and still be dropped, a tenth of CLIP_EPSILON */
const COLLINEAR = 1e-7
/** Degrees of longitude a merged edge spans at most: past it a ring turning round a pole loses which way it winds */
const MERGE_SPAN = 30

/**
 * `ring` without the vertices its edges run straight through, each edge spanning at most MERGE_SPAN of longitude: the polygon clip tests every streamed point against every edge
 * - a ring round a pole, as a limited end's edge at it, carried a vertex every 5° of longitude within 1e-6 rad of the pole: 72 of Hammer → Conic conformal's 149, now 13 of 90, none moved off its edge by over COLLINEAR
 */
const thinned = (ring: Ring): Ring => {
	const vectors = ring.map(cartesian)
	const last = ring.length - 1
	// A vertex another shares stays put: where two slits meet tip to tip, Interrupted sinusoidal's lobes touch there
	const counts = new Map<string, number>()
	for (const point of ring.slice(0, last)) counts.set(String(point), (counts.get(String(point)) ?? 0) + 1)
	const kept = [0]
	for (let i = 1; i < last; i++) {
		const [from, to] = [kept.at(-1) ?? 0, i + 1]
		const [start, end] = [vectors[from], vectors[to]]
		const span = Math.abs((((ring[to]?.[0] ?? 0) - (ring[from]?.[0] ?? 0) + 540) % 360) - 180)
		const normal = start && end && dot(start, end) > 0 ? cross(start, end) : undefined
		const length = normal ? Math.hypot(...normal) : 0
		const straight =
			normal !== undefined &&
			start !== undefined &&
			end !== undefined &&
			length > STUB &&
			span <= MERGE_SPAN &&
			R.range(from + 1, i + 1).every((j) => {
				const vertex = vectors[j]
				return (
					vertex !== undefined &&
					counts.get(String(ring[j])) === 1 &&
					Math.abs(dot(normal, vertex)) <= COLLINEAR * length &&
					dot(cross(start, vertex), normal) >= 0 &&
					dot(cross(vertex, end), normal) >= 0
				)
			})
		if (!straight) kept.push(i)
	}
	const keeping = new Set(kept)
	return [...ring.filter((_, i) => keeping.has(i)), ...ring.slice(last)]
}

/**
 * `sink` opening its polygon once and closing it once, however many of a clip's polygons open it
 * - d3-geo-polygon's clip of a MultiPolygon opens its sink from each polygon whose ring it leaves uncut as the ring ends, and closes it when the polygon does: a second polygon opened it again before the first closed, and the sink's close ran with nothing open (Hammer retroazimuthal's seams on a circle clip: `null is not an object`, 'array of arrays')
 * - one closing inside another's left that one's later rings open, their last edge a chord across Interrupted's lobes
 */
export const shared = (sink: GeoStream): GeoStream => {
	let depth = 0
	return {
		...sink,
		polygonStart: () => void (depth++ || sink.polygonStart()),
		polygonEnd: () => void (--depth || sink.polygonEnd()),
	}
}

/**
 * `ring` opened at its vertex nearest the equator: the polygon clip tests every filled ring against its first vertex, and one 1e-4° from a pole read as inside several land rings, so the clip drew its whole boundary as land (Equirectangular → Icosahedral, Raw, from t = 0.9: borders 46 runs against 170 at t = 1, end shape 19584)
 * - the open ring, so the vertex is not repeated: the caller closes it
 */
const startedAway = (ring: Ring): Ring => {
	const open = ring.slice(0, -1)
	const at = open.reduce(
		(best, [, latitude], i) => (Math.abs(latitude) < Math.abs(open[best]?.[1] ?? Infinity) ? i : best),
		0,
	)
	return [...open.slice(at), ...open.slice(0, at), ...open.slice(at, at + 1)]
}

/** Each ring its own polygon, a hole bridged into the ring round it: in one polygon, rings after the first read as holes. The sphere draws the rings unbridged, so no rim runs along a bridge */
export const polygonClip = (region: readonly Ring[]): Clip => {
	const rings = region.map((ring) => ring.filter((point, i) => !i || geoDistance(ring[i - 1] ?? point, point) >= STUB))
	const clip = geoClipPolygon({
		type: 'MultiPolygon',
		coordinates: bridged(rings.map(thinned)).map((ring) => [startedAway(ring)]),
	})
	return (sink) => {
		// Each polygon's clip opens and closes the sink on its own
		const clipped = clip(shared(relay(sink, (longitude, latitude) => sink.point(longitude, latitude))))
		return {
			...clipped,
			sphere: () => {
				sink.polygonStart()
				for (const ring of rings) {
					sink.lineStart()
					for (const [longitude, latitude] of ring) sink.point(longitude / DEGREES, latitude / DEGREES)
					sink.lineEnd()
				}
				sink.polygonEnd()
			},
		}
	}
}

/** Whether `ring`'s interior holds `point`; a hole's interior is all the sphere outside it */
const holds = (ring: Ring, point?: Point) =>
	point !== undefined && geoContains({ type: 'Polygon', coordinates: [ring] }, point)

/** Radians wide each bridge opens, clear of CLIP_EPSILON */
const BRIDGE = 2 * CLIP_EPSILON

/** Each hole spliced into the ring round it along a bridge BRIDGE wide at their closest vertices: the polygon clip hides points in a hole but cuts no line or fill at it (d3-geo-polygon PR 91) */
const bridged = (rings: readonly Ring[]) => {
	const area = (ring: Ring) => geoArea({ type: 'Polygon', coordinates: [ring] })
	// A hole and its ring each hold the other's boundary; the hole's interior, the sphere outside it, is the larger
	const isHole = (ring: Ring) =>
		rings.some((other) => other !== ring && holds(other, ring[0]) && holds(ring, other[0]) && area(ring) > area(other))
	const [holes, outers] = R.partition(rings, isHole)
	return holes.reduce((kept, hole) => {
		const outer = kept.find((ring) => holds(ring, hole[0]))
		if (!outer) return kept
		const pairs = outer
			.slice(0, -1)
			.flatMap((point, i) => hole.slice(0, -1).map((other, j) => ({ i, j, distance: geoDistance(point, other) })))
		// A hole vertex on one of the ring's has no edge between them to open a bridge to the left of: leftOf of two equal points is NaN, and the polygon clip streamed it
		const apart = pairs.filter((pair) => pair.distance >= STUB)
		const { i, j } = R.firstBy(apart.length ? apart : pairs, (pair) => pair.distance) ?? { i: 0, j: 0 }
		const [from = [0, 0], to = [0, 0]] = [outer[i], hole[j]]
		const [home, back] = leftOf(from, to, BRIDGE)
		const spliced = [
			...outer.slice(0, i + 1),
			...hole.slice(j, -1),
			...hole.slice(0, j),
			back,
			home,
			...outer.slice(i + 1),
		]
		return kept.map((ring) => (ring === outer ? spliced : ring))
	}, outers)
}

/** `region` cut down to what `clip` keeps, streamed through it once, its holes bridged in and the result's left apart: one clip built from the result, never two composed */
export const within = (region: readonly Ring[], clip: Clip) => {
	const rings: Ring[] = []
	const stream = clip({
		point: (longitude, latitude) => void rings.at(-1)?.push([longitude * DEGREES, latitude * DEGREES]),
		lineStart: () => void rings.push([]),
		lineEnd: () => {},
		polygonStart: () => {},
		polygonEnd: () => {},
		sphere: () => {},
	})
	for (const ring of bridged(region)) {
		stream.polygonStart()
		stream.lineStart()
		for (const [longitude, latitude] of ring.slice(0, -1)) stream.point(longitude / DEGREES, latitude / DEGREES)
		stream.lineEnd()
		stream.polygonEnd()
	}
	return rings.filter((ring) => ring.length > 2).map((ring) => [...ring, ...ring.slice(0, 1)])
}
