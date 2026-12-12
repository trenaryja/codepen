import { type GeoRawProjection, geoClipCircle, geoRotation } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import {
	DEGREES,
	type RotationAngles,
	composeRotations,
	invertRotation,
	slerpRotation,
} from '../../utils/rotation.utils'
import { CLIP_EPSILON, type Clip, moving, polygonClip, relay, viaDegrees, within } from './GeoMap.clip'
import { CONTOUR_LATITUDES, FAR, FOLD_STEP } from './GeoMap.folds'
import { type ProjectionEntry, latitudeAt } from './GeoMap.projections'
import {
	type Point,
	type Ring,
	cartesian,
	clampBetween,
	cross,
	densified,
	dot,
	insetRing,
	narrowed,
	offEdges,
	offRim,
	overPoles,
} from './GeoMap.utils'

/** Radians each antimeridian slit opens either side, clear of CLIP_EPSILON */
const SLIT = 1e-4
/**
 * Radians short of each pole a built ring turns: rings that meet at a pole, as interrupted lobes do, break the polygon clip
 * - a raw whose pole is a tip with a vertical tangent, as Van der Grinten III's circle has, loses height as √gap: at 1e-5 its outline ended 0.35% short, the stage fit refit the whole map and its end jumped 1.99 px (Van der Grinten III → AuthaGraph, Both); 1e-6 (CLIP_EPSILON) 0.63 px, 1e-7 0.20 px
 * - 1e-6, not 1e-7: the same 179 verdicts, 3 disagreeing as at 1e-5, and the same 7-class sample's passes
 */
const POLE_GAP = 1e-6
/** Radians a slit keeps open however far its end: the clip merges edges closer, and the slit opens to each side */
const SLIT_FLOOR = CLIP_EPSILON
/**
 * Radians short of a pole the slit floor holds to; nearer, the slit narrows to the pole's corner, where a seamed raw's pole line meets its seam
 * - floored to the corner: Ginzburg IX's horn tips cut 0.5 px short, every Ginzburg IX end rescaled 0.9-1.1 px, a jump on 4 of 5 pairs checked
 * - 1e-4: a 0.6 px notch inside each horn tip, end region 0.4; Peirce quincuncial's 4.5e-4 rad antipode hole still crosses where the floor holds
 */
const FLOOR_COLATITUDE = 1e-4

/** Degrees up to which the slit floor holds one meridian: the last contour latitude, so a run of floored vertices joins along it */
const FLOOR_LATITUDE = Math.max(...CONTOUR_LATITUDES)

/**
 * Radians of longitude off the antimeridian that keep `distance` radians from its plane at `latitude` degrees; one meridian up to FLOOR_LATITUDE, none nearer a pole than FLOOR_COLATITUDE
 * - floored per latitude, a floored run's great circle took its ends' floor, 23× the equator's: regionClip moved a line on the cut short of it, and Airy → Ginzburg IX dropped the antimeridian's graticule line below 86° until t 0.02
 */
const offAntimeridian = (distance: number, latitude: number) =>
	90 - Math.abs(latitude) < FLOOR_COLATITUDE * DEGREES
		? 0
		: Math.asin(Math.min(1, Math.sin(distance) / Math.cos(Math.max(Math.abs(latitude), FLOOR_LATITUDE) / DEGREES)))

/** `reach` radians, cut to keep a SLIT_FLOOR slit open across at `latitude` degrees */
const floored = (reach: number, latitude: number) =>
	Math.min(reach, Math.PI - offAntimeridian(2 * SLIT_FLOOR, latitude))

/**
 * The region from `west` to `east` radians either side of the central meridian at each contour latitude, rounding each pole a hair short
 * - each edge keeps clear of a SLIT_FLOOR slit across, not just in longitude: there one closes toward the poles, and Peirce quincuncial's antipode cap, 1e-6 off Ginzburg IX's end, clipped its 1.8e-9 rad width shut, a dome under Ginzburg IX's south pole line, 49.6 px, ink 0.35
 * - with it, that cap's hole holds mid-blend, where the clip had dropped it: its 180 vertices took Peirce's Both 188 -> 252 ms a frame on justin-pc
 */
export const ringBetween = (west: readonly number[], east: readonly number[]) => {
	const top = 90 - POLE_GAP * DEGREES
	/**
	 * A run's inner vertices go, a floored run's too: the clip intersects every streamed segment with every ring edge
	 * - dropping them cut a Lune draw 39 -> 29 ms, a floored run's Peirce quincuncial's Both 273 -> 252 ms on justin-pc
	 */
	const edge = (reaches: readonly number[], side: number) => {
		const kept = R.zip(reaches, CONTOUR_LATITUDES).map(([reach, latitude]) => floored(reach, latitude))
		return R.zip(kept, CONTOUR_LATITUDES)
			.filter(([reach], i) => reach !== kept[i - 1] || reach !== kept[i + 1])
			.map(([reach, latitude]): Point => [side * reach * DEGREES, latitude])
	}
	const pole = (reaches: readonly number[], side: number, latitude: number): Point[] => {
		const reach = reaches.at(latitude > 0 ? -1 : 0) ?? 0
		const held = Math.sign(latitude) * (90 - FLOOR_COLATITUDE * DEGREES)
		const corner: Point = [side * reach * DEGREES, latitude]
		if (floored(reach, held) === reach) return [corner]
		return [[side * floored(reach, held) * DEGREES, held], corner]
	}
	return densified([
		...edge(west, -1),
		...pole(west, -1, top),
		...pole(east, 1, top).toReversed(),
		...edge(east, 1).toReversed(),
		...pole(east, 1, -top),
		...pole(west, -1, -top).toReversed(),
		...edge(west, -1).slice(0, 1),
	])
}

/** A reach kept inside a frame's own slit `slit` wide and clear of it, so no two edges meet */
export const clearOfSlit = (reach: number, slit = SLIT) => Math.min(reach, Math.PI - 2 * slit)

/** The sphere slit open `slit` radians either side of the antimeridian */
const slitDomain = (slit: number) => [ringBetween(...R.times(2, () => CONTOUR_LATITUDES.map(() => Math.PI - slit)))]

/** An antimeridian end's domain in the frame's own aspect: the frame's own slit already keeps the region inside it */
export const SLIT_DOMAIN = slitDomain(SLIT)

/** Degrees off a pole a cut's vertex reads as on it: d3-geo-projection's Berghaus outline holds its notch there 1e-2° off, and read as off it, the domain cut a sliver along Ginzburg IX's pole line, refit 0.36%, ink 0.381 */
const ON_POLE = 2e-2
const marksPole = (point?: Point) => Math.abs(point?.[1] ?? 0) > 90 - ON_POLE

/**
 * `ring` turning round each pole half its gap short, where d3's clips mark one with vertices within ON_POLE of it, or an edge passes over it: eastward round the north and westward round the south, interior on the right
 * - the edges to a mark pass the pole on the sphere, but sweep the longitudes a raw drawing it as a line spreads across its map: inset, they cut Ginzburg IX's horns and refit its map 0.46% at t = 0+
 * - half the gap, so a cut along the frame's slit doesn't run along its region's rounded pole
 */
const roundPoles = (ring: Ring): Ring => {
	const top = 90 - (POLE_GAP / 2) * DEGREES
	const open = overPoles(ring, POLE_GAP / 2).slice(0, -1)
	const start = open.findIndex((point) => !marksPole(point))
	if (start === -1) return ring
	const turned = [...open.slice(start), ...open.slice(0, start)]
	const rounded = turned.flatMap((point, i): Point[] => {
		if (!marksPole(point)) return [point]
		const [before, after] = [
			turned[i - 1] ?? point,
			turned.slice(i).find((next) => !marksPole(next)) ?? turned[0] ?? point,
		]
		if (marksPole(before)) return []
		const latitude = Math.sign(point[1]) * top
		const sweep =
			point[1] > 0 ? (after[0] - before[0] + 360) % 360 || 360 : -((before[0] - after[0] + 360) % 360 || 360)
		return densified([
			[before[0], latitude],
			[before[0] + sweep, latitude],
		])
	})
	return [...rounded, ...rounded.slice(0, 1)]
}

type Cut = ProjectionEntry['cut']

/**
 * A cut's seams' outer rings `away` from its end, a band narrowed onto its seam as the blend's own tear across it closes, linearly in its weight
 * - held d3's width, AuthaGraph's band cut a gap across Ginzburg IX's map at t = 0+, ink 0.280
 */
const seamRings = (seams: NonNullable<Cut['seams']>, away: number) =>
	seams.polygon.coordinates.flatMap((polygon, p) =>
		polygon.slice(0, 1).map((ring) => {
			const middles = seams.middles?.[p]
			return middles ? narrowed(ring, middles, away) : ring
		}),
	)

/** The lines an end's cut `away` from its end runs along, in its own frame: its seams, or the antimeridian when it has no rim either */
const cutRings = ({ rim, seams }: Cut, away: number): Ring[] => {
	if (seams) return seamRings(seams, away).map((ring) => overPoles(ring, POLE_GAP / 2))
	return rim === undefined ? [[-90, 0, 90].map((latitude): Point => [180, latitude])] : []
}

/**
 * Radians of longitude an end `away` from its own end opens its cuts either side: SLIT at its end, closing toward the other as the blend's own tear across them does, linearly in its weight
 * - held open SLIT wide, Waterman's cuts showed on Ginzburg IX's map at t = 0+ as a hairline through land, ink 0.026
 */
const slitAt = (away: number) => Math.max(SLIT * (1 - away), SLIT_FLOOR)

/** Radians a point on a cut moves to its side, past a slit `slit` wide */
const snapPast = (slit: number) => 3 * slit
const CUT_SNAP = snapPast(SLIT)

/** Moves a point within snapPast(slitAt(away)) of `cut`, aimed into the frame by `unturn`, to the side blends draw it on: inside a rim `away` from its end, and off a seam's edge */
const offCutOf = (cut: Cut, away: number, unturn = (point: Point) => point) => {
	const rim = rimRadius(cut, away)
	const rings = cutRings(cut, away)
	return [
		...(rim === undefined ? [] : [offRim(unturn([0, 0]), rim, CUT_SNAP)]),
		...(rings.length
			? [
					offEdges(
						rings.map((ring) => ring.map(unturn)),
						snapPast(slitAt(away)),
					),
				]
			: []),
	]
}

/** `entry`'s own clip, a point on its cut or rim first moved to the side blends draw it on: a meridian along Interrupted sinusoidal's cut, or on Orthographic's rim, otherwise popped in at the end */
const ownClip = (entry: ProjectionEntry) => moving(entry.projection.preclip(), ...offCutOf(entry.cut, 0))

/** The part of the sphere an end `away` from its own end draws without crossing its cut, one ring per seams polygon; none for a rim alone, which the fold search finds */
const domainOf = ({ rim, seams }: Cut, away: number) => {
	// Turned off their own aspect, Interrupted sinusoidal's lobes, which touch at the poles and on the equator, broke the polygon clip on every frame
	if (seams) return seamRings(seams, away).map((ring) => insetRing(roundPoles(ring), slitAt(away)))
	return rim === undefined ? slitDomain(slitAt(away)) : undefined
}

type Limited = NonNullable<ProjectionEntry['limited']>

/**
 * How much harder a limited end's edges ease toward their pole than the exponents balance: the cut's distance from it runs as away^ease, and the other end's weight times its size there as t^(1 - n·ease)
 * - 1 / (1 + n), stiffness 1, balances the two exponents, but the far end's size outweighs the cut's shift by a constant: at t = 1e-6 Natural Earth → Littrow's pole line sat 0.54 px off its end's (shape 57.4), Conic equal-area → Littrow's fit rescaled 0.45 px, Bertin 1953 → Littrow (Both turning last) 1.02 px
 * - 1.5 cleared all three; 2 left Armadillo → Littrow's shape at 23.3 from 11.1 as the cut moved in from the pole
 */
const EDGE_STIFFNESS = 1.5

/**
 * How a limited end's edges ease toward `pole` with `away`: 1 / (1 + EDGE_STIFFNESS·n), where its size runs as distance^-n there, read a decade apart where edges sit
 * - balances the other end's start speed, t^(1 - n·ease), against the cut, t^ease; a logarithmic blow-up reads n = 0
 * - one ease for every raw popped a start up to 12 px (½: Van der Grinten → Conic conformal; 0.6: Equirectangular → Littrow), at stiffness 1
 */
const edgeEase = (project: Limited['project'], pole: number) => {
	const at = (distance: number) => project(0, pole - Math.sign(pole) * distance)
	const span = (near: number, far: number) => {
		const [[nearX, nearY], [farX, farY]] = [at(near), at(far)]
		return Math.hypot(nearX - farX, nearY - farY)
	}
	return 1 / (1 + EDGE_STIFFNESS * (Math.max(0, Math.log10(span(1e-3, 1e-2) / span(1e-2, 1e-1))) || 0))
}

/**
 * A limited end `away` from its own end of the blend: its domain stops at edges that run from where it meets its limit to the poles as `away` runs 0 → 1, and its limit widens past what they reach
 * - cut at its own edges throughout, the other end popped at t = 0+, up to 88 px (Van der Grinten → Conic conformal)
 * - collapsed onto its own edges throughout, blends folded there and the end jumped up to 64 px (Mercator ↔ Stereographic)
 */
const widened = ({ project, edges, limit }: Limited, away: number) => {
	const top = Math.PI / 2 - POLE_GAP
	const [south, north] = [-top, top].map((pole, side) => {
		const ease = edgeEase(project, pole)
		return (edges[side] ?? []).map(([longitude, latitude]): Point => [
			longitude,
			R.clamp(pole - (pole - latitude) * (1 - away) ** ease, { min: -top, max: top }),
		])
	})
	/** Radians its antimeridian slit opens, as its cut's snap does: held SLIT wide, Transverse Mercator's equator, snapped off its cut, fell in from t = 2/3 and popped in at Ginzburg IX's end */
	const slit = slitAt(away)
	const inset = (edge: readonly Point[] = []) =>
		edge.map(([longitude, latitude]): Point => [
			// Off round meridians, the ends aside: a graticule meridian through a ring vertex fell out of the polygon clip, popping Conic conformal's end 33.7 px
			R.clamp(Math.abs(longitude) < Math.PI ? longitude + SLIT : longitude, {
				min: slit - Math.PI,
				max: Math.PI - slit,
			}) * DEGREES,
			latitude * DEGREES,
		])
	return {
		raw: ((longitude, latitude) => {
			const [x, y] = project(longitude, latitude)
			const widest = limit / (1 - away)
			return [clampBetween(x, -widest, widest), -clampBetween(y, -widest, widest)]
		}) satisfies GeoRawProjection,
		domain: [densified([...inset(north), ...inset(south).toReversed(), ...inset(north).slice(0, 1)])],
		keeps: (longitude: number, latitude: number) =>
			latitude - FOLD_STEP >= latitudeAt(south ?? [], longitude) &&
			latitude + FOLD_STEP <= latitudeAt(north ?? [], longitude),
	}
}

/** `entry`'s clip where it draws alone; a limited end's cuts at its limit's edges and its rim, as blends near it cut: collapsed onto them, its strokes jumped at the end */
export const restClip = (entry: ProjectionEntry) => {
	const { limited, cut } = entry
	if (!limited) return ownClip(entry)
	const rims = cut.rim === undefined ? [] : [circleClip(cut.rim)]
	const region = rims.reduce((kept, clip) => within(kept, clip), widened(limited, 0).domain)
	return moving(regionClip(region), ...offCutOf(cut, 0))
}

/**
 * Each point outside a rim `radius` radians round `center`, both [longitude, latitude] radians in the frame, moved along its parallel to the rim's nearest point there, never across the frame's antimeridian; where its parallel misses the rim, to the rim's top or bottom
 * - along the parallel, not to the rim's nearest point: that one is undefined at the antipode, which an unturned end's cut runs through; the frame's antimeridian outline tucked there drew a chord across Orthographic's disc at t = 0+, an end jump of 14.6 px (Orthographic → Equirectangular), and a diamond across Littrow's square, 18.5 px (Wagner VII → Littrow)
 * - no tuck of a far side onto its rim is continuous everywhere, a disc having no retraction onto its edge; this one breaks only along the frame's antimeridian, where the blend is cut anyway, unless the rim crosses it
 */
const ontoRim = (radius: number, [centerLongitude, centerLatitude]: Point) => {
	// Sines of complements, so a 90° rim round the equator reads 0 exactly and its parallels reach ±90° up to the poles, where Craig's raw draws a line
	const [cosRadius, sinCenter, cosCenter] = [
		Math.sin(Math.PI / 2 - radius),
		Math.sin(centerLatitude),
		Math.sin(Math.PI / 2 - Math.abs(centerLatitude)),
	]
	return (longitude: number, latitude: number): Point => {
		const ratio =
			(cosRadius - Math.sin(latitude) * sinCenter) / (Math.sin(Math.PI / 2 - Math.abs(latitude)) * cosCenter)
		// 0 / 0: a pole on a 90° rim round the equator
		const cos = Number.isNaN(ratio) ? 0 : ratio
		if (cos <= -1) return [longitude, latitude]
		if (cos >= 1) return [centerLongitude, centerLatitude + Math.sign(latitude - centerLatitude) * radius]
		const reach = Math.acos(cos)
		/** Radians of longitude from `longitude` to `other`, the short way round */
		const off = (other: number) => Math.abs(((longitude - other + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
		if (off(centerLongitude) <= reach) return [longitude, latitude]
		const [west, east] = [centerLongitude - reach, centerLongitude + reach]
		if (west >= -Math.PI && east <= Math.PI) return [clampBetween(longitude, west, east), latitude]
		// The rim's arc crosses the antimeridian: its nearer end
		return [off(west) < off(east) ? west : east, latitude]
	}
}

/**
 * `entry`'s raw read from a frame by `toOwn`, its own frame's [0, 0] at `center` there, both radians, with each point outside what it shows drawn where its edge draws, so its far side lies on its outline; undefined when it shows the whole sphere
 * - past a rim: onto the rim along the frame's parallel, as `ontoRim` moves it
 * - past a limit or off a front: onto its edge along its own meridian, the nearest point of it where the edge runs along a parallel
 * - the rim first: a point on a rim of at most 90° stays on it as the edge moves it toward its own equator; a wider rim and a limit together, which the catalog lacks, could leave the rim
 */
const tuckedRaw = (
	{ cut: { rim }, limited, raw }: ProjectionEntry,
	center: Point,
	toOwn: (longitude: number, latitude: number) => readonly [number, number],
): GeoRawProjection | undefined => {
	const capped = rim !== undefined && rim < FAR
	if (!capped && !limited) return
	const rimmed = capped ? ontoRim(rim, center) : (longitude: number, latitude: number): Point => [longitude, latitude]
	const [south, north] = limited?.edges ?? []
	return (longitude, latitude) => {
		const [ownLongitude, ownLatitude] = toOwn(...rimmed(longitude, latitude))
		return raw(
			ownLongitude,
			south && north
				? clampBetween(ownLatitude, latitudeAt(south, ownLongitude), latitudeAt(north, ownLongitude))
				: ownLatitude,
		)
	}
}

/** A limited end's raw past its limit as well, unclamped, its y up as a raw's; undefined for a front, whose limit is Infinity, or an end with no limit */
const unclampedRaw = ({ limited }: ProjectionEntry): GeoRawProjection | undefined => {
	if (!limited || !Number.isFinite(limited.limit)) return
	return (longitude, latitude) => {
		const [x, y] = limited.project(longitude, latitude)
		return [x, -y]
	}
}

/** A clip drawn in the frame `turn` aims at, re-aimed into this one */
const rolled =
	(turn: ReturnType<typeof geoRotation>) =>
	(clip: Clip): Clip =>
	(sink) => {
		const clipped = clip(
			relay(sink, (longitude, latitude) =>
				sink.point(...viaDegrees((point) => turn.invert(point), longitude, latitude)),
			),
		)
		return relay(clipped, (longitude, latitude) => clipped.point(...viaDegrees(turn, longitude, latitude)))
	}

/** Radians a circle clip's frame rolls about its center: d3's circle clip takes a segment within 1e-6 rad of a meridian for one on it, so no graticule line may lie along one in the rolled frame (0.1 rad is 5.73°, the `DEGREES` the roll below converts it by) */
const CIRCLE_ROLL = 0.1

/**
 * The circle clip of `radius` radians round the center of a frame turned `turn` off it, drawn in a frame rolled about that center
 * - a circle is the same either way, but no graticule line lies along a meridian of a rolled frame, and d3's circle clip wider than 90° takes a segment within 1e-6 rad of longitude for one on a meridian and cuts it on the far side of the circle: Airy → Wiechel (Raw) at t = 1e-6 and Azimuthal equal-area → Littrow (Own, 1e-7) drew the central meridian across the picture, the stage fit rescaled
 */
export const circleClip = (radius: number, turn: RotationAngles = [0, 0, 0]) =>
	rolled(geoRotation(composeRotations([0, 0, CIRCLE_ROLL * DEGREES], turn)))(geoClipCircle(radius))

/** Colatitude, radians, inside which a ring keeps every vertex: its pole rounding (`roundPoles`' edges, 5e-7 rad off the pole) breaks the polygon clip once thinned */
const POLAR_KEEP = 1e-3

/**
 * `chain` without the vertices within CLIP_EPSILON of the great circle between its kept ends, each dropped one lying along the arc between them; its last vertex left for the next chain
 * - the polygon clip tests every streamed segment against every ring edge, so its cost runs with the region's vertices: Hammer retroazimuthal's holes, 181 vertices each, keep 41 (the region 565 → 185), and a frame past t = 0.5 cost 1.5-1.9x the antimeridian clip's, now 1.2-1.3x (Times and Interrupted Sinu-Mollweide → Hammer retroazimuthal, Raw)
 * - 1e-5 kept 17 and read as a jump: Times → Hammer retroazimuthal's end 6.72 px against 6.61
 */
const thinChain = (chain: readonly Point[]): Point[] => {
	const [first, last] = [chain[0], chain.at(-1)]
	if (!first || !last || chain.length < 3) return chain.slice(0, -1)
	const [start, end] = [cartesian(first), cartesian(last)]
	const normal = cross(start, end)
	const length = Math.hypot(...normal)
	// Past a quarter turn the great circle through the ends says little of the vertices between
	const short = length > CLIP_EPSILON && dot(start, end) > 0
	const strays = chain.slice(1, -1).map((point) => {
		const vector = cartesian(point)
		const along = dot(cross(start, vector), normal) >= 0 && dot(cross(vector, end), normal) >= 0
		return short && along && Math.abs(point[1]) < 90 - POLAR_KEEP * DEGREES
			? Math.abs(dot(normal, vector)) / length
			: Infinity
	})
	const worst = Math.max(...strays)
	if (worst <= CLIP_EPSILON) return [first]
	const at = 1 + (short && Number.isFinite(worst) ? strays.indexOf(worst) : Math.floor(strays.length / 2))
	return [...thinChain(chain.slice(0, at + 1)), ...thinChain(chain.slice(at))]
}

/** `ring` thinned by `thinChain` in two halves, so no chain closes on itself */
export const thinned = (ring: Ring): Ring => {
	const open = ring.slice(0, -1)
	const middle = open.length >> 1
	const kept = [...thinChain(open.slice(0, middle + 1)), ...thinChain([...open.slice(middle), ...open.slice(0, 1)])]
	return kept.length < 3 ? ring : [...kept, ...kept.slice(0, 1)]
}

/**
 * Radians of rotation off its own aspect up to which an end is drawn unturned, 4e-6 over the 3.1e-6 a half turn's blend makes at the end check's first depth, 1e-6 from an end
 * - turned 1e-7 rad, Ginzburg IX's cut met the frame's slit at the poles inside it, and the clip drew a line across its pole gap (Transverse Mercator → Ginzburg IX, Both), its ink change summing 258
 * - turned, an end's polar run of rings and the frame's own, each POLE_GAP wide, cross until they lie 2 · POLE_GAP apart, and the crossing cut a line along a pole a raw draws as a line: Wiechel → Armadillo at 1.6e-6 (t = 1 - 1e-6), end shape 428.4 on eight cuts; at 7.8e-6 none
 */
const UNTURNED = 4e-6

/** The aspect a frame turned to `aspect` is drawn at for `entry`: its own when within UNTURNED of it, so an end 1e-8 rad into a turn draws as the end does, not with the rounding of a slerp that a limit or a cut on its edge reads as a fold */
export const settledOn = (entry: ProjectionEntry, aspect: RotationAngles) =>
	composeRotations(entry.aspect, invertRotation(aspect)).some((part) => Math.abs(part) >= UNTURNED * DEGREES)
		? aspect
		: entry.aspect

/** `entry` `away` from its own end, read in a frame turned to `aspect` rather than its own: its raw, that raw `tucked` onto its edge when it shows less than the whole sphere, or `unclamped` past its limit, its clip, its domain and what it keeps, re-aimed */
export const aimed = (entry: ProjectionEntry, aspect: RotationAngles, away: number) => {
	const offset = composeRotations(entry.aspect, invertRotation(aspect))
	const own = ownClip(entry)
	const unclamped = unclampedRaw(entry)
	const band = entry.limited && away > 0 ? widened(entry.limited, away) : undefined
	const raw = band?.raw ?? entry.raw
	const turned = offset.some((part) => Math.abs(part) >= UNTURNED * DEGREES)
	const onSlit = !turned && entry.cut.rim === undefined && !entry.cut.seams
	const domain = band?.domain ?? (onSlit ? SLIT_DOMAIN : domainOf(entry.cut, away))
	const keeps = band?.keeps
	/** Radians this end needs the frame's own slit open either side, its seam lying along it or not */
	const slit = onSlit ? slitAt(away) : SLIT_FLOOR
	if (!turned)
		return {
			entry,
			raw,
			tucked: tuckedRaw(entry, [0, 0], (longitude, latitude) => [longitude, latitude]),
			unclamped,
			clip: own,
			domain,
			keeps,
			slit,
			center: [0, 0] satisfies Point,
			aim: (clip: Clip) => clip,
			circle: (radius: number) => circleClip(radius),
			offCuts: offCutOf(entry.cut, away),
		}
	const rotation = geoRotation(offset)
	const unturn = (point: Point) => rotation.invert(point)
	const [centerLongitude, centerLatitude] = unturn([0, 0])
	/** A clip drawn in the end's own frame, re-aimed into this one */
	const aim = rolled(rotation)
	const circle = (radius: number) => circleClip(radius, offset)
	return {
		entry,
		domain: domain?.map((ring) => ring.map(unturn)),
		raw: ((longitude, latitude) => raw(...viaDegrees(rotation, longitude, latitude))) satisfies GeoRawProjection,
		tucked: tuckedRaw(entry, [centerLongitude / DEGREES, centerLatitude / DEGREES], (longitude, latitude) =>
			viaDegrees(rotation, longitude, latitude),
		),
		unclamped:
			unclamped &&
			(((longitude, latitude) => unclamped(...viaDegrees(rotation, longitude, latitude))) satisfies GeoRawProjection),
		keeps: keeps && ((longitude: number, latitude: number) => keeps(...viaDegrees(rotation, longitude, latitude))),
		slit,
		center: [centerLongitude, centerLatitude] satisfies Point,
		clip: aim(own),
		aim,
		circle,
		offCuts: offCutOf(entry.cut, away, unturn),
	}
}
export type Aimed = ReturnType<typeof aimed>
/** `t` runs 0 → 1 over the blend, from `from` to `to` */
export type Frame = { t: number; rotate: RotationAngles; from: Aimed; to: Aimed }

/**
 * An end's rim, widening from its own radius at its end of the blend to the whole sphere at the other as `away` runs 0 → 1; none past π
 * - a rim no fold marks, as Stereographic's 142°, is d3's choice: blends drew past it and snapped back at the end (29 of 240 pairs, a jump on every strategy)
 */
export const rimRadius = ({ rim }: Cut, away: number) => {
	if (rim === undefined) return
	const radius = rim + (Math.PI - rim) * away
	return radius < FAR ? radius : undefined
}

/** Each end in a frame whose aspect turns from one end's to the other's, so each end's own cut lines up when it arrives */
export const frameOf = (from: ProjectionEntry, to: ProjectionEntry, t: number, view: RotationAngles): Frame => {
	const aspect = slerpRotation(from.aspect, to.aspect, t)
	return { t, rotate: composeRotations(aspect, view), from: aimed(from, aspect, t), to: aimed(to, aspect, 1 - t) }
}

/**
 * Radians the frame's own slit opens either side of its antimeridian: what an unturned end seamed along it needs, so it closes as that end's weight does
 * - held SLIT wide, Ginzburg IX's seam left a hairline through Cubic's land and outline 1e-6 short of Cubic's end, ink 0.028
 */
export const frameSlit = ({ from, to }: Frame) => Math.max(from.slit, to.slit)

/** `region`'s clip, each point first moved out of the frame's own slit `slit` wide: a meridian along it, wholly inside the slit, fell out until an end drew it */
export const regionClip = (region: readonly Ring[], slit = SLIT) =>
	moving(polygonClip(region), ([longitude, latitude]) => {
		const limit = (Math.PI - Math.max(snapPast(slit), offAntimeridian(snapPast(SLIT_FLOOR), latitude))) * DEGREES
		return [clampBetween(longitude, -limit, limit), latitude]
	})
