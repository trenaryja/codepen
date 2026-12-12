import {
	type GeoProjection,
	type GeoRawProjection,
	geoClipAntimeridian,
	geoDistance,
	geoProjection,
} from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { DEGREES, type RotationAngles } from '../../utils/rotation.utils'
import { type Clip, moving, polygonClip, spanned, within } from './GeoMap.clip'
import {
	type Aimed,
	type Frame,
	SLIT_DOMAIN,
	circleClip,
	clearOfSlit,
	frameSlit,
	regionClip,
	restClip,
	rimRadius,
	ringBetween,
	thinned,
} from './GeoMap.ends'
import { CONTOUR_LATITUDES, FAR, FOLD_STEP, capRadius, contourReaches } from './GeoMap.folds'
import { holdOf } from './GeoMap.hold'
import type { ProjectionEntry } from './GeoMap.projections'
import type { Point, Ring } from './GeoMap.utils'

export type ProjectionPair = { from: ProjectionEntry; to: ProjectionEntry; via: ProjectionEntry }
export type ProjectionBlend = { projection: GeoProjection; notes: string[] }
/** Draws any t in any view, the pair's clip edges read over t once, on first draw */
export type PreparedBlend = ((t: number, view: RotationAngles) => ProjectionBlend) & {
	/** Reads the clip edges ahead of the first draw until `deadline`, a `performance.now()`: those drawing `t` needs, every one when not given; true once they are in */
	readUntil: (deadline: number, t?: number) => boolean
}
/** Each frame's ends and aspect at `t` */
export type FrameAt = (from: ProjectionEntry, to: ProjectionEntry, t: number, view: RotationAngles) => Frame
/** How a cut prepares a pair, on the frames `frameAt` gives */
export type Prepare = (pair: ProjectionPair, frameAt: FrameAt) => PreparedBlend

export const lerpRaw = (from: GeoRawProjection, to: GeoRawProjection, t: number): GeoRawProjection => {
	if (t === 0) return from
	if (t === 1) return to
	return (longitude, latitude) => {
		const [x0, y0] = from(longitude, latitude)
		const [x1, y1] = to(longitude, latitude)
		return [x0 + t * (x1 - x0), y0 + t * (y1 - y0)]
	}
}

/** A frame's clip edges, radians, as its fold search finds them, and the frame drawn from them */
export type Shape = {
	/** Each edge read on demand, so a hold bisecting toward one edge's jump reads only that edge */
	edges: (frame: Frame, blend: GeoRawProjection) => readonly (() => number)[]
	draw: (frame: Frame, blend: GeoRawProjection, edges: readonly number[]) => ProjectionBlend
}

const readEdges = (edges: readonly (() => number)[]) => edges.map((edge) => edge())

/** The region cutting every longitude past `reach`, at any latitude */
export const lune = ([reach = FAR]: readonly number[], slit: number) => ({
	notes: [`reach ±${(reach * DEGREES).toFixed(1)}°`],
	region: [ringBetween(...R.times(2, () => CONTOUR_LATITUDES.map(() => clearOfSlit(reach, slit))))],
})

/**
 * The lune with its edge at `reaches`, west then east per contour latitude, so one bad latitude doesn't crop them all
 * - the region alone bounds the blend: a raw clamp to the reach, linear between contour latitudes, strayed 0.1° off the region's great-circle edge and threw a point across Cubic's cut (Ginzburg IX → Cubic, a 351 px stray line)
 */
export const contour = (reaches: readonly number[], slit: number) => {
	const [west, east] = [reaches.slice(0, CONTOUR_LATITUDES.length), reaches.slice(CONTOUR_LATITUDES.length)]
	const all = reaches.map((reach) => reach * DEGREES)
	return {
		notes: [`reach ${Math.min(...all).toFixed(0)}°–${Math.max(...all).toFixed(0)}°`],
		/** The fold-free region, inside the frame's own slit */
		region: [ringBetween(...R.map([west, east] as const, (reach) => reach.map((edge) => clearOfSlit(edge, slit))))],
	}
}

// Radians, unlike clipAngle
export const cap = ([radius = FAR]: readonly number[]) => ({
	clip: circleClip(radius),
	notes: [`cap ${(radius * DEGREES).toFixed(1)}°`],
})

export const project = (raw: GeoRawProjection, rotate: RotationAngles, clip: Clip, center: Point = [0, 0]) => {
	const projection = geoProjection(raw).rotate(rotate).center(center)
	return projection.preclip(spanned(clip, raw, projection))
}

/** Raw units from the origin at which a raw is read as singular: at the end check's 1e-6 weight it moves the anchor 1e-3, 0.14 px at the stage's scale of 142 */
const SINGULAR = 1e3

/**
 * The point d3 puts at the stage fit's translate, frame coordinates in degrees: the frame's center, or an end's own center where the other end's raw is singular at it and not at its own
 * - the translate is where the anchor lands, so it runs into each end's only if the anchor stays put in the picture; Littrow's pole lies 1e-8 rad from Wiechel's center at t = 1e-8, its raw 6e7 there, so t · raw moved the anchor 0.6 (84 px) at every t, and the fit read 82.8 px with the picture the same (Wiechel → Littrow, six cuts)
 */
export const anchorOf = ({ from, to }: Frame): Point => {
	const size = (center: Point, end: Aimed) => {
		const [x, y] = end.raw(center[0] / DEGREES, center[1] / DEGREES)
		return Math.hypot(x, y)
	}
	const [fromSingular, toSingular] = [size([0, 0], from) >= SINGULAR, size([0, 0], to) >= SINGULAR]
	if (toSingular && !fromSingular && size(to.center, from) < SINGULAR) return to.center
	if (fromSingular && !toSingular && size(from.center, to) < SINGULAR) return from.center
	return [0, 0]
}

/** A frame between the ends, each point first moved off both ends' cuts and rims as each end's rest clip moves it, so a line along one keeps its side up to the end */
export const projectBlend = (raw: GeoRawProjection, frame: Frame, clip: Clip) =>
	project(raw, frame.rotate, moving(clip, ...frame.from.offCuts, ...frame.to.offCuts), anchorOf(frame))

/** Each circle end's rim, as radii round the frame's center: off an end's own center only by an aspect offset that is zero at that end */
export const rimRadii = ({ from, to, t }: Frame) =>
	R.filter([rimRadius(from.entry.cut, t), rimRadius(to.entry.cut, 1 - t)], R.isDefined)

/**
 * Whether `reaches` cut short of the frame's own slit `slit` wide; a region that doesn't still rounds each pole and slits the antimeridian, so it clips as an end alone does instead
 * - uncut, Own's region jumped 208 ends ink 0.2 at their pole lines (Natural Earth, Aitoff, Van der Grinten)
 * - and Both's refit Cox 5% at its end: Cox draws its north pole as its triangle's tip, where the 1e-5 rad round showed as a notch (Ginzburg IX → Cox)
 */
export const cutsShort = (reaches: readonly number[], slit: number) =>
	reaches.some((edge) => clearOfSlit(edge, slit) < clearOfSlit(FAR, slit))

/** The end Own cuts clips on: one with seams over one cut at the antimeridian, the target's on a tie; none when both ends have a rim alone */
const cutterOf = ({ from, to }: Frame) =>
	R.sortBy(
		[to, from].filter(({ entry: { cut } }) => cut.seams !== undefined || cut.rim === undefined),
		(end) => !end.entry.cut.seams,
	)[0]

const cuttersOf = ({ from, to }: Frame) => [from, to].filter((end) => end.domain)

/** Radians off a limited end's keeps a fold reads as hidden, which its polygon edges leave in doubt: Armadillo's raw turns back at -70.00°, its south edge 1.05e-3 rad on, and the sliver between read as a fold (Armadillo → Airocean, Lune reach 0° at t = 1e-8) */
export const KEEPS_MARGIN = 2e-3

/**
 * Where the frame's ends show a fold: inside each limited end's keeps, and with `rimMargin` each rim, that many radians wider; none when every point counts
 * - a fold outside a limited end's keeps is hidden by the cut at its domain (`domainsOf`), and a search reading it as visible cut the blend short of the end's own picture: Armadillo's south back, hidden by its limit, read as a fold at t = 1e-8, reach 0° (Armadillo → Airocean, Lune and Own after)
 * - a rim for Contour, Own and Both, whose per-latitude reaches the rim's circle clip cuts: one reaching past Satellite's, which no fold marks, left a stray band, Ginzburg IX → Satellite's end 136.00 px; Both at no margin drew Craig's tails, 136.00 px (Bromley → Craig); a lune's reaches are meridians, which no margin serves: 0 drew Craig's tails (Lune) and 1e-3 Satellite's band, so Lune reads none and `clippedTo` gives its edges the rim apart (`atRim`, `cap`)
 * - a rim wider than its own: at it Craig's raw turns back, and a fold read hidden there let the circle clip 1e-6 rad wider draw 136 px tails at t = 1 - 1e-6 (Bromley → Craig, Contour); 1e-3 rad wide still drew them, 2e-3 (KEEPS_MARGIN) did not
 */
export const keepsOf = (frame: Frame, rimMargin?: number) => {
	const kept = [frame.from, frame.to].flatMap((end) => end.keeps ?? [])
	const rimmed = rimsOf(frame, rimMargin)
	if (!kept.length && !rimmed) return
	return (longitude: number, latitude: number) =>
		kept.every((keep) => keep(longitude, latitude - KEEPS_MARGIN) && keep(longitude, latitude + KEEPS_MARGIN)) &&
		(rimmed?.(longitude, latitude) ?? true)
}

/** Each circle rim in the frame, round its end's center */
const circlesOf = ({ from, to, t }: Frame) =>
	(
		[
			[from, t],
			[to, 1 - t],
		] as const
	).flatMap(([end, away]) => {
		const radius = rimRadius(end.entry.cut, away)
		return radius === undefined ? [] : { center: end.center, radius }
	})

/** Where each of the frame's rims, `rimMargin` radians wider, holds a point; none without a margin or a rim */
const rimsOf = (frame: Frame, rimMargin?: number) => {
	const rims = circlesOf(frame)
	if (rimMargin === undefined || !rims.length) return
	return (longitude: number, latitude: number) =>
		rims.every(
			({ center, radius }) => geoDistance([longitude * DEGREES, latitude * DEGREES], center) < radius + rimMargin,
		)
}

/** Whether a seamed `cutter`'s own clip cuts the frame: while the cutter outweighs the other end, and an end is limited */
const seamClips = ({ from, to, t }: Frame, cutter: Aimed) =>
	(cutter === from ? t : 1 - t) < 0.5 && [from, to].some(({ keeps }) => keeps)

/**
 * `region` cut down to a seamed end's own clip, each limited or seamed end's domain and each whole rim, as one polygon clip, and whether the seam or a domain cut it
 * - a seamed end's clip as well as its domain while it outweighs the other end and one is limited (`seamClips`): by its domain alone, Airocean's end jumped 77.87 px (Armadillo → Airocean, Lune and Contour); past the half, or with no limited end, the domain alone, its seams closing as the end's weight does, since the clip's full width cut the other end's picture from t = 0+ (Airy → Hammer retroazimuthal, Contour: end shape 5589; Mercator → Hammer retroazimuthal, 17238)
 * - not a plain end's, which the antimeridian clip already does: it drew Conic equidistant's end 2.9 px off (Wagner VI → Conic equidistant, Lune)
 */
const endsCut = (frame: Frame, region: readonly Ring[]) => {
	const [cutter, domains] = [cutterOf(frame), domainsOf(cuttersOf(frame))]
	const seamed = cutter?.entry.cut.seams && seamClips(frame, cutter) ? cutter : undefined
	return [
		inside(capped(frame, seamed ? within(region, seamed.clip) : region), domains),
		Boolean(seamed) || domains.length > 0,
	] as const
}

/** `clip` after each end's own rim circle */
const afterRims =
	(frame: Frame, clip: Clip): Clip =>
	(sink) =>
		[...ownRims(frame), clip].reduceRight((stream, next) => next(stream), sink)

/** The frame's raw: its ends lerped, each rimmed end with the frame's slit glued shut */
const closedBlend = (frame: Frame) => lerpRaw(slitClosed(frame.from), slitClosed(frame.to), frame.t)

/** The distinct domains `ends` draw inside, but for the frame's own slit, which its regions already keep inside; one clip per distinct domain, as cut twice along the same edges, Butterfly -> Collignon polyhedral kept slivers on arm64, 1% of its map */
const domainsOf = (ends: readonly Aimed[]) =>
	R.uniqueWith(
		ends.flatMap(({ domain }) => (!domain || domain === SLIT_DOMAIN ? [] : [domain])),
		R.isDeepEqual,
	)

/** `region` cut down to `domains` */
const inside = (region: readonly Ring[], domains: readonly (readonly Ring[])[]) =>
	domains.map(polygonClip).reduce((kept, clip) => within(kept, clip), region)

/** The circle clips at each end's own rim, where it is narrower than the widest the frame's slit leaves */
const ownRims = (frame: Frame) =>
	rimmedEnds(frame).flatMap(({ end, own }) => (own !== undefined && own <= WIDEST_RIM ? [end.circle(own)] : []))

/** Contour's fold-free region cut down to one end's own clip, as one polygon clip; a cap when both ends are circles */
export const ownCuts: Shape = {
	edges: (frame, blend) =>
		cutterOf(frame)
			? contourReaches(blend, keepsOf(frame, KEEPS_MARGIN))
			: capRadius(blend, rimRadii(frame), keepsOf(frame)),
	draw: (frame, blend, edges) => {
		const cutter = cutterOf(frame)
		if (!cutter) {
			const capped = capCuts.draw(frame, blend, edges)
			return { ...capped, notes: ['both ends circles', ...capped.notes] }
		}
		const slit = frameSlit(frame)
		const contoured = contour(edges, slit)
		// A seamed cutter cuts by its domain, closing as it does toward the other end, unless an end is limited and the cutter outweighs the other (`seamClips`), where it keeps its clip too: by its domain alone, Airocean's end jumped 77.87 px (Armadillo → Airocean); a plain one by its clip, the antimeridian's: the seamed end's clip, at full width throughout, cut the other end's picture along the net at its end (Equirectangular → Dodecahedral, 25.78 px) and notched the net's own (Littrow → Dodecahedral, 17.98 px). An end that keeps only part of the sphere also draws inside its domain, or its hidden side, which `keepsOf` leaves out of the reaches, shows
		const seamed = cutter.entry.cut.seams !== undefined
		const domains = domainsOf([...(seamed ? [cutter] : []), ...[frame.from, frame.to].filter(({ keeps }) => keeps)])
		const region =
			cutsShort(edges, slit) || domains.length
				? inside(
						capped(
							frame,
							seamed && seamClips(frame, cutter) ? within(contoured.region, cutter.clip) : contoured.region,
						),
						domains,
					)
				: []
		return {
			projection: projectBlend(
				closedBlend(frame),
				frame,
				afterRims(frame, region.length ? regionClip(region, slit) : withWholeRims(frame, cutter.clip)),
			),
			notes: [`cut on ${cutter.entry.name}'s seams`, ...contoured.notes],
		}
	},
}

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

/** Radians of the widest rim a frame keeps clear of its own slit */
const WIDEST_RIM = Math.PI - 2.25 * (Math.PI - clearOfSlit(Math.PI))

/** Each end with a rim in the frame, and the radius it has there */
const rimmedEnds = ({ from, to, t }: Frame) =>
	(
		[
			[from, t],
			[to, 1 - t],
		] as const
	).flatMap(([end, away]) => (end.entry.cut.rim === undefined ? [] : { end, own: rimRadius(end.entry.cut, away) }))

/**
 * The circle clips, at the widest rim the frame's slit leaves, of each end whose rim shows the whole sphere but a hair
 * - a blend drawn without it filled land the other way up from t = 0+, its end drawing Wiechel's 1.7e-5 rad rim (Wiechel → Icosahedral, Raw, Contour, Own after: shape 49189)
 */
const wholeRims = (frame: Frame) =>
	rimmedEnds(frame).flatMap(({ end, own }) => (own !== undefined && own <= WIDEST_RIM ? [] : [end.circle(WIDEST_RIM)]))

/**
 * `clip` with `wholeRims`' circles ahead of it, as one polygon clip when two ends' rims are whole
 * - two circle clips chained inverted the land fill, d3 losing which side of a ring is inside: Airy → Wiechel (Raw, Turn first) from t = 1 - 1e-6, end shape 35273.6; one polygon clip of both holes, 0.9
 */
const withWholeRims =
	(frame: Frame, clip: Clip): Clip =>
	(sink) => {
		const [caps, slit] = [wholeRims(frame), frameSlit(frame)]
		const rims = caps.length > 1 ? [regionClip(capped(frame, lune([], slit).region), slit)] : caps
		return [...rims, clip].reduceRight((stream, next) => next(stream), sink)
	}

/** `region` cut by `wholeRims`' circles, as one polygon clip, so fills keep their winding */
const capped = (frame: Frame, region: readonly Ring[]) =>
	wholeRims(frame).reduce((kept, clip) => within(kept, clip), region)

/** Contour's fold-free region cut down to both ends' domains and circle ends' rims, as one polygon clip */
export const bothCuts: Shape = {
	edges: (frame, blend) => {
		const cutters = cuttersOf(frame)
		if (!cutters.length) return ownCuts.edges(frame, blend)
		return contourReaches(blend, keepsOf(frame, KEEPS_MARGIN))
	},
	draw: (frame, blend, edges) => {
		const cutters = cuttersOf(frame)
		// Without a cutter the cap holds the rims, and no slit opens for them to show
		if (!cutters.length) return ownCuts.draw(frame, blend, edges)
		const rims = ownRims(frame)
		const caps = wholeRims(frame)
		const slit = frameSlit(frame)
		const contoured = contour(edges, slit)
		const domains = domainsOf(cutters)
		const region = inside(capped(frame, contoured.region), domains)
		if (!region.length) return ownCuts.draw(frame, blend, readEdges(ownCuts.edges(frame, blend)))
		const cut = domains.length || caps.length || cutsShort(edges, slit) ? regionClip(region, slit) : geoClipAntimeridian
		const chained: Clip = (sink) => [...rims, cut].reduceRight((stream, clip) => clip(stream), sink)
		return {
			projection: projectBlend(closedBlend(frame), frame, chained),
			notes: [`cut on ${cutters.map((end) => end.entry.name).join(' and ')}`, ...contoured.notes],
		}
	},
}

/** `shape` blends the frame's ends; each end draws as it does alone, but for a line along its cut, held to the side blends draw it on */
export const interpolate = (
	frame: Frame,
	t: number,
	shape: (blend: GeoRawProjection) => ProjectionBlend,
): ProjectionBlend => {
	if (t === 0)
		return {
			projection: project(frame.from.raw, frame.rotate, frame.from.aim(restClip(frame.from.entry)), anchorOf(frame)),
			notes: [],
		}
	if (t === 1)
		return {
			projection: project(frame.to.raw, frame.rotate, frame.to.aim(restClip(frame.to.entry)), anchorOf(frame)),
			notes: [],
		}
	return shape(lerpRaw(frame.from.raw, frame.to.raw, t))
}

const NO_VIEW: RotationAngles = [0, 0, 0]

/** `shape` drawn on `frameAt`'s frames, its edges held over t */
export const heldOn = (frameAt: (t: number, view: RotationAngles) => Frame, shape: Shape): PreparedBlend => {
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
export const shaped =
	(shape: Shape): Prepare =>
	({ from, to }, frameAt) =>
		heldOn((t, view) => frameAt(from, to, t, view), shape)

/** Radians either side of a rim its own fold lies within: the stencil and the walk's bisection leave it 2.3e-5 in (Craig's, Satellite's); wider, a real fold dropped out of the reach, a pop at the lune's edge (0.115° dropped Orthographic → Azimuthal equal-area's 179.64° to 180°, 6.3 px) */
const RIM_FOLD = 1e-4

/**
 * Where a point lies past `RIM_FOLD` short of one of the frame's rims, or on a parallel one misses: a fold there is the rim's own turn, a rim's far side or a parallel's, none of which shows, no lune edge
 * - past a rim, not only at it: a fold on the equator 166° from Airy's center, outside its 147° rim, cut the lune at 166° from t = 1e-6 and took the bands of Airy's disc beyond it, an end jump of 43.25 px (Airy → Wiechel, Lune)
 */
const atRimOf = (frame: Frame) => {
	const rims = circlesOf(frame)
	if (!rims.length) return
	return (longitude: number, latitude: number) =>
		rims.some(
			({ center, radius }) =>
				geoDistance([longitude * DEGREES, latitude * DEGREES], center) > radius - RIM_FOLD ||
				Math.abs(latitude - center[1] / DEGREES) > radius,
		)
}

/** The parallels, 1° apart and short of the poles where every longitude is one point, `rimReach` reads a rim's longitudes at */
const RIM_PARALLELS = R.range(-89, 90).map((degrees) => degrees / DEGREES)
/**
 * The longitude, radians either side of the central meridian, past which none of the frame's rims holds a point, short of it by the fold search's stencil, so a lune cut at it leaves out the band a clip circle a hair wider than a rim's own draws; the sphere's when no rim holds
 * - read on the parallels `RIM_PARALLELS` give: a rim holding one whole reaches π on it
 */
const rimReach = (frame: Frame) =>
	Math.min(
		FAR,
		...circlesOf(frame).map(({ center, radius }) => {
			const [centerLongitude = 0, centerLatitude = 0] = center.map((angle) => angle / DEGREES)
			const reach = Math.max(
				...RIM_PARALLELS.map((latitude) => {
					const cosine =
						(Math.cos(radius) - Math.sin(latitude) * Math.sin(centerLatitude)) /
						(Math.cos(latitude) * Math.cos(centerLatitude))
					return cosine >= 1 ? 0 : Math.abs(centerLongitude) + (cosine <= -1 ? Math.PI : Math.acos(cosine))
				}),
			)
			return reach - 2 * FOLD_STEP
		}),
	)

/** The blend clipped to `cut`'s fold-free region, cut down to each end's own clip, domain and rim */
export const clippedTo = (
	edges: (
		blend: GeoRawProjection,
		keeps?: (longitude: number, latitude: number) => boolean,
		atRim?: (longitude: number, latitude: number) => boolean,
		cap?: number,
	) => readonly (() => number)[],
	cut: typeof lune,
	rimMargin?: number,
): Shape => ({
	edges: (frame, blend) => edges(blend, keepsOf(frame, rimMargin), atRimOf(frame), rimReach(frame)),
	draw: (frame, blend, reaches) => {
		const slit = frameSlit(frame)
		const { notes, region } = cut(reaches, slit)
		const [kept, cuts] = endsCut(frame, region)
		const clip =
			kept.length && (cutsShort(reaches, slit) || wholeRims(frame).length || cuts)
				? regionClip(kept, slit)
				: withWholeRims(frame, geoClipAntimeridian)
		return { projection: projectBlend(closedBlend(frame), frame, afterRims(frame, clip)), notes }
	},
})

/** A circle clip at the nearest fold, inside each seamed or limited end's own clip and domain, and the antimeridian's when an end has no rim: bare, it left a plain end's seam open (Wagner VI → Conic equidistant, Ginzburg IX → Satellite: 25.78 and 34.85 px at the plain end) */
export const capCuts: Shape = {
	edges: (frame, blend) => capRadius(blend, rimRadii(frame), keepsOf(frame)),
	draw: (frame, blend, edges) => {
		const { clip, notes } = cap(edges)
		const slit = frameSlit(frame)
		const [region, cuts] = endsCut(frame, within(lune([], slit).region, clip))
		return {
			projection: projectBlend(
				closedBlend(frame),
				frame,
				region.length && (cuts || cutterOf(frame)) ? regionClip(region, slit) : clip,
			),
			notes,
		}
	},
}

/**
 * The clip a lerp draws a frame under: the antimeridian, or where an end cut along seams draws its own region, that region cut down to the seams' domains and the circle ends' rims as one polygon clip
 * - an end's seams cut only while it outweighs the other end: its seam clip never closes, so past the half the blend drew the other end's own picture with the seam's hairline across it (Gingery → Mercator, Raw before: 13.84 px end jump at 1 - 1e-6)
 * - a limited end's domain cuts throughout: under the antimeridian alone, its band past the limit collapsed onto the limit's line, an end jump of 93.27 px (Gingery → Mercator) and 136.00 px (Mollweide → Mercator)
 * - lerped under the antimeridian alone, a seamed end's tear drew every graticule line across it: Times → Hammer retroazimuthal, Raw turning first, filled the end's two holes with stripes, a 66 px jump at 1e-6 from the end
 * - each end's own rim clips throughout: without it a rimmed end's hidden far side drew from t = 0+ (Gnomonic → Satellite, an end jump of 566 px, ink 55417)
 */
const lerpClip = (frame: Frame): Clip => {
	const domains = R.uniqueWith(
		(
			[
				[frame.from, 1 - frame.t],
				[frame.to, frame.t],
			] as const
		).flatMap(([{ entry, domain, keeps }, weight]) =>
			domain && ((weight > 0.5 && entry.cut.seams) || keeps) ? [domain] : [],
		),
		R.isDeepEqual,
	)
	// Whole-rim caps, no cutter: the antimeridian cut is left off, as a cap at an antipode lying on it drew a spike in the outline (Orthographic → Azimuthal equal-area, 36 px)
	const antimeridian: Clip = cutterOf(frame) || !wholeRims(frame).length ? geoClipAntimeridian : (sink) => sink
	if (!domains.length) return afterRims(frame, withWholeRims(frame, antimeridian))
	const slit = frameSlit(frame)
	const region = inside(capped(frame, lune([], slit).region), domains).map(thinned)
	if (!region.length) return afterRims(frame, withWholeRims(frame, antimeridian))
	const rims = rimmedEnds(frame).flatMap(({ end, own }) =>
		own !== undefined && own <= WIDEST_RIM ? [end.circle(own)] : [],
	)
	return (sink) => [...rims, regionClip(region, slit)].reduceRight((stream, clip) => clip(stream), sink)
}

/** Lerps the frame's raws, each end first as `held` holds it, point by point and cuts at the antimeridian between the ends, or on a seamed end's own seams */
export const lerped =
	(held = (end: Aimed) => end): Prepare =>
	({ from, to }, frameAt) =>
		Object.assign(
			(t: number, view: RotationAngles) => {
				const placed = frameAt(from, to, t, view)
				const frame = { ...placed, from: held(placed.from), to: held(placed.to) }
				return interpolate(frame, t, () => ({
					projection: projectBlend(closedBlend(frame), frame, lerpClip(frame)),
					notes: [],
				}))
			},
			{ readUntil: () => true },
		)
