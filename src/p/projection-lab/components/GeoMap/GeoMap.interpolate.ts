import {
	type GeoProjection,
	type GeoRawProjection,
	geoClipAntimeridian,
	geoClipCircle,
	geoDistance,
	geoProjection,
} from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import {
	DEGREES,
	type RotationAngles,
	composeRotations,
	invertRotation,
	slerpRotation,
} from '../../utils/rotation.utils'
import { type Clip, moving, polygonClip, spanned, within } from './GeoMap.clip'
import {
	type Aimed,
	type Frame,
	SLIT_DOMAIN,
	aimed,
	clearOfSlit,
	frameOf,
	frameSlit,
	regionClip,
	restClip,
	rimRadius,
	ringBetween,
} from './GeoMap.ends'
import { CONTOUR_LATITUDES, FAR, capRadius, contourReaches, luneReach } from './GeoMap.folds'
import { holdOf } from './GeoMap.hold'
import { boxedIn, extentOf, finiteLimit, lerpBox, lerpSqueezed } from './GeoMap.plane'
import type { ProjectionEntry } from './GeoMap.projections'

export type ProjectionPair = { from: ProjectionEntry; to: ProjectionEntry; via: ProjectionEntry }
export type ProjectionBlend = { projection: GeoProjection; notes: string[] }
/** Draws any t in any view, the pair's clip edges read over t once, on first draw */
export type PreparedBlend = ((t: number, view: RotationAngles) => ProjectionBlend) & {
	/** Reads the clip edges ahead of the first draw until `deadline`, a `performance.now()`: those drawing `t` needs, every one when not given; true once they are in */
	readUntil: (deadline: number, t?: number) => boolean
}
/** Each frame's ends and aspect at `t` */
type FrameAt = (from: ProjectionEntry, to: ProjectionEntry, t: number, view: RotationAngles) => Frame
type Cut = {
	label: string
	blurb: string
	prepare: (pair: ProjectionPair, frameAt: FrameAt) => PreparedBlend
}

const lerpRaw = (from: GeoRawProjection, to: GeoRawProjection, t: number): GeoRawProjection => {
	if (t === 0) return from
	if (t === 1) return to
	return (longitude, latitude) => {
		const [x0, y0] = from(longitude, latitude)
		const [x1, y1] = to(longitude, latitude)
		return [x0 + t * (x1 - x0), y0 + t * (y1 - y0)]
	}
}

/** A frame's clip edges, radians, as its fold search finds them, and the frame drawn from them */
type Shape = {
	/** Each edge read on demand, so a hold bisecting toward one edge's jump reads only that edge */
	edges: (frame: Frame, blend: GeoRawProjection) => readonly (() => number)[]
	draw: (frame: Frame, blend: GeoRawProjection, edges: readonly number[]) => ProjectionBlend
}

const readEdges = (edges: readonly (() => number)[]) => edges.map((edge) => edge())

/** The region cutting every longitude past `reach`, at any latitude */
const lune = ([reach = FAR]: readonly number[], slit: number) => ({
	notes: [`reach ±${(reach * DEGREES).toFixed(1)}°`],
	region: [ringBetween(...R.times(2, () => CONTOUR_LATITUDES.map(() => clearOfSlit(reach, slit))))],
})

/** PROTOTYPE: an end that shows less than the whole sphere, each point past what it shows held on its edge: its map has no place there, so a point takes one of its edge's, as `tucked` moves it */
const edgeHeld = (end: Aimed): Aimed => (end.tucked ? { ...end, raw: end.tucked } : end)

/**
 * The lune with its edge at `reaches`, west then east per contour latitude, so one bad latitude doesn't crop them all
 * - the region alone bounds the blend: a raw clamp to the reach, linear between contour latitudes, strayed 0.1° off the region's great-circle edge and threw a point across Cubic's cut (Ginzburg IX → Cubic, a 351 px stray line)
 */
const contour = (reaches: readonly number[], slit: number) => {
	const [west, east] = [reaches.slice(0, CONTOUR_LATITUDES.length), reaches.slice(CONTOUR_LATITUDES.length)]
	const all = reaches.map((reach) => reach * DEGREES)
	return {
		notes: [`reach ${Math.min(...all).toFixed(0)}°–${Math.max(...all).toFixed(0)}°`],
		/** The fold-free region, inside the frame's own slit */
		region: [ringBetween(...R.map([west, east] as const, (reach) => reach.map((edge) => clearOfSlit(edge, slit))))],
	}
}

// Radians, unlike clipAngle
const cap = ([radius = FAR]: readonly number[]) => ({
	clip: geoClipCircle(radius),
	notes: [`cap ${(radius * DEGREES).toFixed(1)}°`],
})

const project = (raw: GeoRawProjection, rotate: RotationAngles, clip: Clip) => {
	const projection = geoProjection(raw).rotate(rotate)
	return projection.preclip(spanned(clip, raw, projection))
}

/** A frame between the ends, each point first moved off both ends' cuts and rims as each end's rest clip moves it, so a line along one keeps its side up to the end */
const projectBlend = (raw: GeoRawProjection, { rotate, from, to }: Frame, clip: Clip) =>
	project(raw, rotate, moving(clip, ...from.offCuts, ...to.offCuts))

/** Each circle end's rim, as radii round the frame's center: off an end's own center only by an aspect offset that is zero at that end */
const rimRadii = ({ from, to, t }: Frame) =>
	R.filter([rimRadius(from.entry.cut, t), rimRadius(to.entry.cut, 1 - t)], R.isDefined)

/**
 * Whether `reaches` cut short of the frame's own slit `slit` wide; a region that doesn't still rounds each pole and slits the antimeridian, so it clips as an end alone does instead
 * - uncut, Own's region jumped 208 ends ink 0.2 at their pole lines (Natural Earth, Aitoff, Van der Grinten)
 * - and Both's refit Cox 5% at its end: Cox draws its north pole as its triangle's tip, where the 1e-5 rad round showed as a notch (Ginzburg IX → Cox)
 */
const cutsShort = (reaches: readonly number[], slit: number) =>
	reaches.some((edge) => clearOfSlit(edge, slit) < clearOfSlit(FAR, slit))

/** The end Own cuts clips on: one with seams over one cut at the antimeridian, the target's on a tie; none when both ends have a rim alone */
const cutterOf = ({ from, to }: Frame) =>
	R.sortBy(
		[to, from].filter(({ entry: { cut } }) => cut.seams !== undefined || cut.rim === undefined),
		(end) => !end.entry.cut.seams,
	)[0]

/** Contour's fold-free region cut down to one end's own clip, as one polygon clip; a cap when both ends are circles */
const ownCuts: Shape = {
	edges: (frame, blend) => (cutterOf(frame) ? contourReaches(blend) : capRadius(blend, rimRadii(frame))),
	draw: (frame, blend, edges) => {
		const cutter = cutterOf(frame)
		if (!cutter) {
			const capped = cap(edges)
			return { projection: projectBlend(blend, frame, capped.clip), notes: ['both ends circles', ...capped.notes] }
		}
		const slit = frameSlit(frame)
		const contoured = contour(edges, slit)
		const region = cutsShort(edges, slit) ? within(contoured.region, cutter.clip) : []
		return {
			projection: projectBlend(blend, frame, region.length ? regionClip(region, slit) : cutter.clip),
			notes: [`cut on ${cutter.entry.name}'s seams`, ...contoured.notes],
		}
	},
}

const cuttersOf = ({ from, to }: Frame) => [from, to].filter((end) => end.domain)

/**
 * Longitude with the band 3 slits wide inside the clamp stretched 2x, so the clamp lands on ±π
 * - the fixed slit, not the frame's: narrowed with it, Ginzburg IX's seam reached Azimuthal equidistant's raw near its antipode, a 0.6 px slide along its rim, ink 0.024
 */
const glued = (longitude: number) => {
	const snap = 1.5 * (Math.PI - clearOfSlit(Math.PI))
	const inner = Math.PI - 2 * snap
	const size = Math.abs(longitude)
	return size <= inner ? longitude : Math.sign(longitude) * Math.min(inner + 2 * (size - inner), Math.PI)
}

/** A rimmed end's raw with the frame's slit glued shut; any other keeps it, its seam already there */
const slitClosed = (end: Aimed): GeoRawProjection =>
	end.entry.cut.rim === undefined ? end.raw : (longitude, latitude) => end.raw(glued(longitude), latitude)

/** Contour's fold-free region cut down to both ends' domains and circle ends' rims, as one polygon clip */
const bothCuts: Shape = {
	edges: (frame, blend) => {
		const cutters = cuttersOf(frame)
		if (!cutters.length) return ownCuts.edges(frame, blend)
		// Each rim too: reaching past Satellite's, which no fold marks, Ginzburg IX → Satellite jumped at Satellite's end, ink 0.084
		const rims = (
			[
				[frame.from, frame.t],
				[frame.to, 1 - frame.t],
			] as const
		).flatMap(([end, away]) => {
			const radius = rimRadius(end.entry.cut, away)
			return radius === undefined ? [] : { center: end.center, radius }
		})
		return contourReaches(
			blend,
			(longitude, latitude) =>
				cutters.every((end) => end.keeps?.(longitude, latitude) ?? true) &&
				rims.every(({ center, radius }) => geoDistance([longitude * DEGREES, latitude * DEGREES], center) < radius),
		)
	},
	draw: (frame, blend, edges) => {
		const cutters = cuttersOf(frame)
		// Without a cutter the cap holds the rims, and no slit opens for them to show
		if (!cutters.length) return ownCuts.draw(frame, blend, edges)
		const widestRim = Math.PI - 2.25 * (Math.PI - clearOfSlit(Math.PI))
		const rimmed = (
			[
				[frame.from, frame.t],
				[frame.to, 1 - frame.t],
			] as const
		).flatMap(([end, away]) => (end.entry.cut.rim === undefined ? [] : { end, own: rimRadius(end.entry.cut, away) }))
		const rims = rimmed.flatMap(({ end, own }) =>
			own !== undefined && own <= widestRim ? [end.aim(geoClipCircle(own))] : [],
		)
		const caps = rimmed.flatMap(({ end, own }) =>
			own !== undefined && own <= widestRim ? [] : [end.aim(geoClipCircle(widestRim))],
		)
		const slit = frameSlit(frame)
		const contoured = contour(edges, slit)
		// The region already keeps inside the frame's own slit; cutting it there again only costs vertices
		const domains = cutters.flatMap(({ domain }) => (!domain || domain === SLIT_DOMAIN ? [] : [domain]))
		// One clip per distinct domain: cut twice along the same edges, Butterfly -> Collignon polyhedral kept slivers on arm64, 1% of its map
		const region = [...R.uniqueWith(domains, R.isDeepEqual).map(polygonClip), ...caps].reduce(
			(kept, clip) => within(kept, clip),
			contoured.region,
		)
		if (!region.length) return ownCuts.draw(frame, blend, readEdges(ownCuts.edges(frame, blend)))
		const cut = domains.length || caps.length || cutsShort(edges, slit) ? regionClip(region, slit) : geoClipAntimeridian
		const chained: Clip = (sink) => [...rims, cut].reduceRight((stream, clip) => clip(stream), sink)
		return {
			projection: projectBlend(lerpRaw(slitClosed(frame.from), slitClosed(frame.to), frame.t), frame, chained),
			notes: [`cut on ${cutters.map((end) => end.entry.name).join(' and ')}`, ...contoured.notes],
		}
	},
}

/** `shape` blends the frame's ends; each end draws as it does alone, but for a line along its cut, held to the side blends draw it on */
const interpolate = (frame: Frame, t: number, shape: (blend: GeoRawProjection) => ProjectionBlend): ProjectionBlend => {
	if (t === 0)
		return { projection: project(frame.from.raw, frame.rotate, frame.from.aim(restClip(frame.from.entry))), notes: [] }
	if (t === 1)
		return { projection: project(frame.to.raw, frame.rotate, frame.to.aim(restClip(frame.to.entry))), notes: [] }
	return shape(lerpRaw(frame.from.raw, frame.to.raw, t))
}

const NO_VIEW: RotationAngles = [0, 0, 0]

/** `shape` drawn on `frameAt`'s frames, its edges held over t */
const heldOn = (frameAt: (t: number, view: RotationAngles) => Frame, shape: Shape): PreparedBlend => {
	const { hold, readUntil } = holdOf((t) => {
		const frame = frameAt(t, NO_VIEW)
		return shape.edges(frame, lerpRaw(frame.from.raw, frame.to.raw, frame.t))
	})
	const draw = (t: number, view: RotationAngles) => {
		const frame = frameAt(t, view)
		return interpolate(frame, t, (blend) => shape.draw(frame, blend, hold(t, readEdges(shape.edges(frame, blend)))))
	}
	// Each end draws at rest under its own clip, never the hold
	return Object.assign(draw, { readUntil: (deadline: number, t?: number) => t === 0 || t === 1 || readUntil(deadline) })
}

/** A cut drawing `shape` on its frames */
const shaped =
	(shape: Shape): Cut['prepare'] =>
	({ from, to }, frameAt) =>
		heldOn((t, view) => frameAt(from, to, t, view), shape)

/** The blend clipped to `cut`'s fold-free region */
const clippedTo = (edges: (blend: GeoRawProjection) => readonly (() => number)[], cut: typeof lune): Shape => ({
	edges: (_frame, blend) => edges(blend),
	draw: (frame, blend, reaches) => {
		const slit = frameSlit(frame)
		const { notes, region } = cut(reaches, slit)
		return {
			projection: projectBlend(blend, frame, cutsShort(reaches, slit) ? regionClip(region, slit) : geoClipAntimeridian),
			notes,
		}
	},
})

/** Lerps the frame's raws, each end first as `held` holds it, point by point and cuts at the antimeridian between the ends */
const lerped =
	(held = (end: Aimed) => end): Cut['prepare'] =>
	({ from, to }, frameAt) =>
		Object.assign(
			(t: number, view: RotationAngles) => {
				const placed = frameAt(from, to, t, view)
				const frame = { ...placed, from: held(placed.from), to: held(placed.to) }
				return interpolate(frame, t, (blend) => ({
					projection: projectBlend(blend, frame, geoClipAntimeridian),
					notes: [],
				}))
			},
			{ readUntil: () => true },
		)

/**
 * Horizon's clip: the sphere slit at the antimeridian, cut down to a seamed end's domain as Both cuts it, its seams narrowing onto their line away from its end; inside each end's rim as it widens away from its end
 * - on the antimeridian alone, Conic conformal → Interrupted Sinu-Mollweide drew across the lobes' gaps up to their end, a 101.6 px jump there, and Wagner VII → Littrow drew Littrow's far hemisphere up to its end, 26.2 px
 * - on the seamed end's own clip, its lobes cut Conic conformal's map from t = 0+, a 136 px jump
 */
const horizonClip = (frame: Frame): Clip => {
	const { from, to, t } = frame
	const seamed = [from, to].find((end) => end.entry.cut.seams && end.domain)
	const rims = (
		[
			[from, t],
			[to, 1 - t],
		] as const
	).flatMap(([end, away]) => {
		const radius = rimRadius(end.entry.cut, away)
		return radius === undefined ? [] : [end.aim(geoClipCircle(radius))]
	})
	const slit = frameSlit(frame)
	// The lune reaching FAR is the whole sphere inside the frame's slit
	const region = seamed?.domain ? within(lune([FAR], slit).region, polygonClip(seamed.domain)) : []
	const cut = region.length ? regionClip(region, slit) : geoClipAntimeridian
	return (sink) => [...rims, cut].reduceRight((stream, clip) => clip(stream), sink)
}

/**
 * PROTOTYPE: a limited end blended unclamped, both ends lerped in a plane squeezed to a disc its limit sets, and the frame cut to a box from the other end's extent to that end's limit; Raw when no end has a finite limit
 */
const horizonCut: Cut['prepare'] = (pair, frameAt) => {
	const { from, to } = pair
	const [fromLimit, toLimit] = [finiteLimit(from), finiteLimit(to)]
	if (fromLimit === undefined && toLimit === undefined) return lerped()(pair, frameAt)
	const limits = [fromLimit ?? toLimit ?? 0, toLimit ?? fromLimit ?? 0] as const
	const [fromBox, toBox] = [extentOf(from), extentOf(to)]
	return Object.assign(
		(t: number, view: RotationAngles) => {
			const frame = frameAt(from, to, t, view)
			return interpolate(frame, t, () => {
				const limit = limits[0] + frame.t * (limits[1] - limits[0])
				const raw = lerpSqueezed(
					frame.from.unclamped ?? frame.from.raw,
					frame.to.unclamped ?? frame.to.raw,
					frame.t,
					limit,
				)
				return {
					projection: boxedIn(projectBlend(raw, frame, horizonClip(frame)), raw, lerpBox(fromBox, toBox, frame.t)),
					notes: [],
				}
			})
		},
		{ readUntil: () => true },
	)
}

const viaLeg = (start: ProjectionEntry, end: ProjectionEntry, frameAt: FrameAt) => ({
	note: `${start.name} → ${end.name}`,
	draw: heldOn((s, view) => frameAt(start, end, s, view), bothCuts),
})

/** How each end of a blend is cut, with the aspect turning over the frames `frameAt` gives; simplest first */
export const CUTS = {
	raw: {
		label: 'Raw lerp',
		blurb: 'Lerps the two raw projections point by point and cuts at the antimeridian between the ends. Hides nothing.',
		prepare: lerped(),
	},
	lune: {
		label: 'Lune',
		blurb:
			"The itinerary's technique, generalized: a numeric search finds the longitude where the blend first folds at any latitude, and a polygon clip cuts every longitude past it.",
		prepare: shaped(clippedTo(luneReach, lune)),
	},
	edge: {
		label: 'Edge',
		blurb:
			'PROTOTYPE: Raw lerp, with each end that shows less than the whole sphere (a rim, a limit, a front) holding every point past what it shows on its edge, along its parallel past a rim and its meridian past a limit, so its far side shrinks into its outline over the whole blend.',
		prepare: lerped(edgeHeld),
	},
	horizon: {
		label: 'Horizon',
		blurb:
			"PROTOTYPE: Raw lerp with an end that runs to infinity past its limit drawn unclamped, both ends lerped in a plane squeezed to a disc its limit sets, so a point bound for infinity moves outward steadily and leaves through the map's edge; the frame is cut to a box blended from the other end's extent to that end's limit. Raw when neither end has a limit.",
		prepare: horizonCut,
	},
	contour: {
		label: 'Contour',
		blurb:
			'The lune with its fold found per latitude and per side, so the edge follows the fold instead of the worst latitude cropping every other.',
		prepare: shaped(clippedTo(contourReaches, contour)),
	},
	cap: {
		label: 'Cap',
		blurb:
			'No cut at all: a circle clip at the nearest fold in any direction. Clean when both raws are seamless (azimuthal to azimuthal); anything with an antimeridian seam tears.',
		prepare: shaped({
			edges: (frame, blend) => capRadius(blend, rimRadii(frame)),
			draw: (frame, blend, edges) => {
				const capped = cap(edges)
				return { projection: projectBlend(blend, frame, capped.clip), notes: capped.notes }
			},
		}),
	},
	own: {
		label: 'Own cuts',
		blurb:
			"Contour, clipped on an end's own cut instead of the antimeridian and aimed in that end's frame: interrupted maps open along their real seams, polyhedral nets along their edges. The other end's cut isn't honored.",
		prepare: shaped(ownCuts),
	},
	both: {
		label: 'Both cuts',
		blurb:
			"Own cuts, honoring both ends: each frame, the contour's fold-free region is cut down to each end's domain (its net, its lobes, or the sphere slit at its antimeridian) and the result becomes one polygon clip. One clip built from the intersection, not two composed, so fills keep their winding.",
		prepare: shaped(bothCuts),
	},
	via: {
		label: 'Via',
		blurb:
			'Two legs of both cuts through an intermediate projection: what laps or tears between the ends may not between each end and the middle.',
		prepare: ({ from, to, via }, frameAt) => {
			const legs = [viaLeg(from, via, frameAt), viaLeg(via, to, frameAt)] as const
			const legAt = (t: number) => (t < 0.5 ? { leg: legs[0], s: 2 * t } : { leg: legs[1], s: 2 * t - 1 })
			const draw = (t: number, view: RotationAngles) => {
				const { leg, s } = legAt(t)
				const blend = leg.draw(s, view)
				return { ...blend, notes: [leg.note, ...blend.notes] }
			}
			const readUntil = (deadline: number, t?: number) =>
				(t === undefined ? legs.map((leg) => ({ leg, s: t })) : [legAt(t)]).every(({ leg, s }) =>
					leg.draw.readUntil(deadline, s),
				)
			return Object.assign(draw, { readUntil })
		},
	},
} satisfies Record<string, Cut>
export type CutKey = keyof typeof CUTS
export const CUT_KEYS = R.keys(CUTS)

/** When the aspect turns from the start's to the target's, when the two differ */
export const TURNS = {
	during: { label: 'Turn during', blurb: "The aspect turns over the whole blend, each end's cut turning with it." },
	before: {
		label: 'Turn first',
		blurb:
			"The first half turns the globe to the target's aspect inside the start projection; the rest blends in that one aspect, where each end's cut sits where it belongs.",
	},
	after: {
		label: 'Turn last',
		blurb:
			"The first half blends in the start's aspect, each end's cut where it belongs; the rest turns the globe to the target's aspect inside the target projection.",
	},
}
export type TurnKey = keyof typeof TURNS
export const TURN_KEYS = R.keys(TURNS)

/** Each end in its own aspect, the globe held at `aspect` */
const heldAt =
	(aspect: RotationAngles): FrameAt =>
	(from, to, t, view) => ({
		t,
		rotate: composeRotations(aspect, view),
		from: aimed(from, from.aspect, t),
		to: aimed(to, to.aspect, 1 - t),
	})

/** Whether the globe turns between ends drawn at these aspects */
const turnsBetween = (from: RotationAngles, to: RotationAngles) =>
	composeRotations(to, invertRotation(from)).some((part) => Math.abs(part) > 1e-9)

/** `cut` with the aspect turning during the blend, or in a half of its own `turn` puts before or after it, inside the end it leaves from or arrives at */
const timed = (cut: Cut, turn: TurnKey) => (pair: ProjectionPair) => {
	const { from, to } = pair
	if (turn === 'during' || !turnsBetween(from.aspect, to.aspect)) return cut.prepare(pair, frameOf)
	const first = turn === 'before'
	const blend = cut.prepare(pair, heldAt(first ? to.aspect : from.aspect))
	const end = first ? from : to
	const blending = (t: number) => (first ? t >= 0.5 : t <= 0.5)
	const blendT = (t: number) => (first ? 2 * t - 1 : 2 * t)
	const draw = (t: number, view: RotationAngles) =>
		blending(t)
			? blend(blendT(t), view)
			: {
					projection: project(
						end.raw,
						composeRotations(slerpRotation(from.aspect, to.aspect, first ? 2 * t : 2 * t - 1), view),
						restClip(end),
					),
					notes: ['turning'],
				}
	const readUntil = (deadline: number, t?: number) =>
		t === undefined ? blend.readUntil(deadline) : !blending(t) || blend.readUntil(deadline, blendT(t))
	return Object.assign(draw, { readUntil })
}

/** The strategy cutting as `cut` does and turning at `turn`, keyed by the cut alone when it turns during */
export const strategyKeyOf = (cut: CutKey, turn: TurnKey) => (turn === 'during' ? cut : (`${cut} ${turn}` as const))

/** Every cut at every turn; turning during first, so a pick between strategies that draw alike, at the same speed, falls to the simpler */
export const STRATEGY_KEYS = TURN_KEYS.flatMap((turn) => CUT_KEYS.map((cut) => strategyKeyOf(cut, turn)))
export type InterpolationStrategyKey = (typeof STRATEGY_KEYS)[number]

/** The strategies drawing distinct motions between ends at these aspects: every cut at every turn where the globe turns, else each cut turning during alone, since the others draw as it does */
export const strategyKeysBetween = (from: RotationAngles, to: RotationAngles) =>
	turnsBetween(from, to) ? STRATEGY_KEYS : CUT_KEYS

/** A strategy's cut and turn, its label and blurb, and how it prepares a pair */
export const strategyOf = (key: InterpolationStrategyKey) => {
	const [cut, turn = 'during'] = key.split(' ', 2)
	if (!R.isIncludedIn(cut, CUT_KEYS) || !R.isIncludedIn(turn, TURN_KEYS)) throw new Error(`No strategy "${key}"`)
	const during = turn === 'during'
	return {
		cut,
		turn,
		label: during ? CUTS[cut].label : `${CUTS[cut].label}, ${TURNS[turn].label.toLowerCase()}`,
		blurb: during ? CUTS[cut].blurb : `${CUTS[cut].blurb} ${TURNS[turn].blurb}`,
		prepare: timed(CUTS[cut], turn),
	}
}
