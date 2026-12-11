import type { MultiPolygon } from 'geojson'
import {
	type GeoProjection,
	type GeoRawProjection,
	type GeoStream,
	geoAzimuthalEqualArea,
	geoAzimuthalEquidistant,
	geoCircle,
	geoConicConformal,
	geoConicEqualArea,
	geoConicEquidistant,
	geoDistance,
	geoEqualEarth,
	geoEquirectangular,
	geoGnomonic,
	geoInterpolate,
	geoMercator,
	geoNaturalEarth1,
	geoOrthographic,
	geoPath,
	geoProjection,
	geoStereographic,
	geoTransverseMercatorRaw,
} from 'https://esm.sh/d3-geo'
import {
	geoAirocean,
	geoBerghaus,
	geoCahillKeyes,
	geoClipPolygon,
	geoCox,
	geoCubic,
	geoDeltoidal,
	geoDodecahedral,
	geoGingery,
	geoHealpix,
	geoIcosahedral,
	geoImago,
	geoInterruptedBoggs,
	geoInterruptedHomolosine,
	geoInterruptedMollweide,
	geoInterruptedMollweideHemispheres,
	geoInterruptedSinuMollweide,
	geoInterruptedSinusoidal,
	geoPolyhedralButterfly,
	geoPolyhedralCollignon,
	geoPolyhedralWaterman,
	geoRhombic,
	geoTetrahedralLee,
} from 'https://esm.sh/d3-geo-polygon'
import {
	geoAiry,
	geoAitoff,
	geoArmadillo,
	geoArmadilloRaw,
	geoAugust,
	geoBaker,
	geoBertin1953,
	geoBoggs,
	geoBonne,
	geoBromley,
	geoCollignon,
	geoCraig,
	geoCraster,
	geoCylindricalEqualArea,
	geoCylindricalStereographic,
	geoEckert1,
	geoEckert2,
	geoEckert3,
	geoEckert4,
	geoEckert5,
	geoEckert6,
	geoEisenlohr,
	geoFahey,
	geoFoucaut,
	geoFoucautSinusoidal,
	geoGinzburg4,
	geoGinzburg5,
	geoGinzburg6,
	geoGinzburg8,
	geoGinzburg9,
	geoGringorten,
	geoGringortenQuincuncial,
	geoGuyou,
	geoHammer,
	geoHammerRetroazimuthal,
	geoHammerRetroazimuthalRaw,
	geoHill,
	geoHomolosine,
	geoHufnagel,
	geoHyperelliptical,
	geoKavrayskiy7,
	geoLagrange,
	geoLarrivee,
	geoLaskowski,
	geoLittrow,
	geoLoximuthal,
	geoMiller,
	geoMollweide,
	geoMtFlatPolarParabolic,
	geoMtFlatPolarQuartic,
	geoMtFlatPolarSinusoidal,
	geoNaturalEarth2,
	geoNellHammer,
	geoNicolosi,
	geoPatterson,
	geoPeirceQuincuncial,
	geoPolyconic,
	geoRectangularPolyconic,
	geoRobinson,
	geoSatellite,
	geoSinuMollweide,
	geoSinusoidal,
	geoTimes,
	geoVanDerGrinten,
	geoVanDerGrinten2,
	geoVanDerGrinten3,
	geoVanDerGrinten4,
	geoWagner4,
	geoWagner6,
	geoWagner7,
	geoWiechel,
	geoWinkel3,
} from 'https://esm.sh/d3-geo-projection'
import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import { DEGREES, type RotationAngles } from '../../utils/rotation.utils'
import { relay, shared } from './GeoMap.clip'
import { type Point, bandMiddles, clampBetween, jacobianAt, reachAlong } from './GeoMap.utils'

const SPHERE = { type: 'Sphere' } as const
/** Points within 60° of a raw's center its local scale is sampled at; the median shrugs off any seam among them */
const SCALE_SAMPLES = R.range(-4, 5)
	.flatMap((i) => R.range(-4, 5).map((j): Point => [i * 15, j * 15]))
	.filter((point) => geoDistance(point, [0, 0]) <= Math.PI / 3)

type Members = Record<string, Spec['make'] | Spec>
type Spec = {
	make: () => GeoProjection
	/** The rotation the projection is drawn at; defaults to the factory's own */
	aspect?: RotationAngles
	/** Largest |x| or |y| the normalized raw reaches; needed where its sphere runs to infinity, and cut at the antimeridian. Without one, x and y clamp half its drawn size past each edge */
	limit?: number
	/** Where, in radians, its raw draws its map, where d3 throws the rest off it; blends widen past it as past a `limit` */
	front?: (longitude: number, latitude: number) => boolean
	/** Its polygon cut is a tree of bands narrower than its edges, each vertex nearest its own across the band: Imago's, inverting points just inside each edge of its plane, and Berghaus's arms, 0.02° wide */
	banded?: boolean
}

/** `longitude` turned half round the pole, `half` its half turn in its unit */
const halfTurned = (longitude: number, half: number) => (longitude > 0 ? longitude - half : longitude + half)

/**
 * `projection` cut along `seams` as well as its clip circle, its clip answering both as cutOf reads them
 * - d3-geo-polygon moves a point on its antimeridian 1e-5 rad off it, there through the circle's hole: Hammer retroazimuthal swept a meridian on it 35° round its rim at its end, ink 0.099; turned half round, that meridian runs through the clip's center
 */
const seamed = (projection: GeoProjection, seams: MultiPolygon) => {
	const [circle, angle] = [projection.preclip(), projection.clipAngle()]
	const turned = geoClipPolygon({
		...seams,
		coordinates: seams.coordinates.map((rings) =>
			rings.map((ring) => ring.map(([longitude = 0, latitude = 0]) => [halfTurned(longitude, 180), latitude])),
		),
	})
	const clip = (sink: GeoStream) => {
		const kept = circle(sink)
		const polygon = turned(
			shared(relay(kept, (longitude, latitude) => kept.point(halfTurned(longitude, Math.PI), latitude))),
		)
		return relay(polygon, (longitude, latitude) => polygon.point(halfTurned(longitude, Math.PI), latitude))
	}
	return projection.preclip(Object.assign(clip, { polygon: () => seams, clipAngle: () => angle }))
}

/**
 * Hammer retroazimuthal rebuilt from its raw, its tear cut as seams: a band between its two faces, vertex by vertex
 * - d3's own `rotate` adds its parallel and its outline is drawn by hand: reset to [0, 0, 0], its clip left the antipode and its outline went, ink 0.350
 * - its back hemisphere draws flipped, tearing the map along the great circle 90° off its center's meridian: uncut, meridians crossing it drew chords across the lobes, 7.88 px
 * - each face 1e-2° short of the tear, as d3's outline holds: faces sharing it broke d3-geo-polygon's clip into stripes
 */
const hammerRetroazimuthal = () => {
	const parallel = geoHammerRetroazimuthal().parallel()
	const tear = geoCircle().center([0, -parallel]).radius(90)().coordinates.flat()
	const face = (center: Point) =>
		tear.map(([longitude = 0, latitude = 0]) => geoInterpolate([longitude, latitude], center)(1e-2 / 90))
	return seamed(
		geoProjection(geoHammerRetroazimuthalRaw(parallel / DEGREES))
			.rotate([0, -parallel])
			.clipAngle(geoHammerRetroazimuthal().clipAngle()),
		{ type: 'MultiPolygon', coordinates: [[face([0, -parallel])], [face([180, parallel]).toReversed()]] },
	)
}

const armadilloRaw = geoArmadilloRaw(geoArmadillo().parallel() / DEGREES)
/** Below Armadillo's front, which reaches y −1.14, and above its back, which d3 throws 10 south to −9.81 for an SVG clip path to hide */
const ARMADILLO_THROWN = -5

/**
 * Armadillo with its back drawn where its raw puts it, before d3 throws it south
 * - thrown and clamped, it hung a curtain of graticule and land below the map at rest, failing the end against 89 of its 104 partners
 */
const armadillo = () =>
	geoProjection((longitude, latitude) => {
		const [x, y] = armadilloRaw(longitude, latitude)
		return [x, y < ARMADILLO_THROWN ? y + 10 : y]
	})

const FAMILIES = {
	Azimuthal: {
		Orthographic: geoOrthographic,
		Stereographic: geoStereographic,
		Gnomonic: geoGnomonic,
		'Azimuthal equal-area': geoAzimuthalEqualArea,
		'Azimuthal equidistant': geoAzimuthalEquidistant,
		'Satellite (vertical perspective)': geoSatellite,
		Airy: geoAiry,
		Wiechel: geoWiechel,
		Nicolosi: geoNicolosi,
	},
	Cylindrical: {
		Equirectangular: geoEquirectangular,
		Mercator: { make: geoMercator, limit: Math.PI },
		'Transverse Mercator': {
			make: () => geoProjection(geoTransverseMercatorRaw),
			aspect: [0, 0, 90],
			limit: Math.PI,
		},
		Miller: geoMiller,
		'Cylindrical equal-area': geoCylindricalEqualArea,
		'Cylindrical stereographic': geoCylindricalStereographic,
		Patterson: geoPatterson,
	},
	Pseudocylindrical: {
		'Natural Earth': geoNaturalEarth1,
		'Natural Earth II': geoNaturalEarth2,
		'Equal Earth': geoEqualEarth,
		Robinson: geoRobinson,
		Mollweide: geoMollweide,
		Sinusoidal: geoSinusoidal,
		Homolosine: geoHomolosine,
		'Sinu-Mollweide': geoSinuMollweide,
		'Eckert I': geoEckert1,
		'Eckert II': geoEckert2,
		'Eckert III': geoEckert3,
		'Eckert IV': geoEckert4,
		'Eckert V': geoEckert5,
		'Eckert VI': geoEckert6,
		'Kavrayskiy VII': geoKavrayskiy7,
		'Wagner IV': geoWagner4,
		'Wagner VI': geoWagner6,
		'Craster parabolic': geoCraster,
		'Boggs eumorphic': geoBoggs,
		Fahey: geoFahey,
		Times: geoTimes,
		'Baker dinomic': geoBaker,
		Collignon: geoCollignon,
		Loximuthal: geoLoximuthal,
		Foucaut: geoFoucaut,
		'Foucaut sinusoidal': geoFoucautSinusoidal,
		Hyperelliptical: geoHyperelliptical,
		'McBryde–Thomas parabolic': geoMtFlatPolarParabolic,
		'McBryde–Thomas quartic': geoMtFlatPolarQuartic,
		'McBryde–Thomas sinusoidal': geoMtFlatPolarSinusoidal,
		Hufnagel: geoHufnagel,
		Bromley: geoBromley,
	},
	Lenticular: {
		Aitoff: geoAitoff,
		Hammer: geoHammer,
		'Winkel tripel': geoWinkel3,
		'Wagner VII': geoWagner7,
		'Nell–Hammer': geoNellHammer,
		'Bertin 1953': geoBertin1953,
		Larrivée: geoLarrivee,
		Laskowski: geoLaskowski,
		Hill: geoHill,
		'Ginzburg IV': geoGinzburg4,
		'Ginzburg V': geoGinzburg5,
		'Ginzburg VI': geoGinzburg6,
		'Ginzburg VIII': geoGinzburg8,
		'Ginzburg IX': geoGinzburg9,
	},
	Conic: {
		'Conic conformal': { make: () => geoConicConformal().parallels([30, 60]), limit: 1.5 * Math.PI },
		'Conic equal-area': () => geoConicEqualArea().parallels([20, 50]),
		'Conic equidistant': () => geoConicEquidistant().parallels([20, 50]),
		Bonne: geoBonne,
		Polyconic: geoPolyconic,
		'Rectangular polyconic': geoRectangularPolyconic,
	},
	Polyconic: {
		'Van der Grinten': geoVanDerGrinten,
		'Van der Grinten II': geoVanDerGrinten2,
		'Van der Grinten III': geoVanDerGrinten3,
		'Van der Grinten IV': geoVanDerGrinten4,
		Lagrange: geoLagrange,
		August: geoAugust,
		Eisenlohr: geoEisenlohr,
		Armadillo: {
			make: armadillo,
			front: (longitude, latitude) => armadilloRaw(longitude, latitude)[1] > ARMADILLO_THROWN,
		},
		Guyou: geoGuyou,
		'Peirce quincuncial': geoPeirceQuincuncial,
		'Gringorten quincuncial': geoGringortenQuincuncial,
		Gringorten: geoGringorten,
		Littrow: { make: geoLittrow, limit: Math.PI },
		Craig: geoCraig,
		'Hammer retroazimuthal': { make: hammerRetroazimuthal, banded: true },
	},
	Interrupted: {
		'Interrupted homolosine': geoInterruptedHomolosine,
		'Interrupted sinusoidal': geoInterruptedSinusoidal,
		'Interrupted Boggs': geoInterruptedBoggs,
		'Interrupted Mollweide': geoInterruptedMollweide,
		'Interrupted Mollweide hemispheres': geoInterruptedMollweideHemispheres,
		'Interrupted Sinu-Mollweide': geoInterruptedSinuMollweide,
		'Berghaus star': { make: geoBerghaus, banded: true },
		Gingery: geoGingery,
		HEALPix: geoHealpix,
	},
	Polyhedral: {
		Butterfly: geoPolyhedralButterfly,
		'Collignon polyhedral': geoPolyhedralCollignon,
		Waterman: geoPolyhedralWaterman,
		Airocean: geoAirocean,
		'Cahill–Keyes': geoCahillKeyes,
		Cubic: geoCubic,
		Dodecahedral: geoDodecahedral,
		Icosahedral: geoIcosahedral,
		Rhombic: geoRhombic,
		Deltoidal: geoDeltoidal,
		'Tetrahedral Lee': geoTetrahedralLee,
		Cox: geoCox,
		AuthaGraph: { make: geoImago, banded: true },
	},
} satisfies Record<string, Members>

export type ProjectionFamily = keyof typeof FAMILIES
export const PROJECTION_FAMILIES = R.keys(FAMILIES)

export const PROJECTION_CATALOG = R.entries(FAMILIES).flatMap(([family, members]) =>
	R.entries<Members>(members).map(([name, spec]): { name: string; family: ProjectionFamily; spec: Spec } => ({
		name,
		family,
		spec: typeof spec === 'function' ? { make: spec } : spec,
	})),
)

const MULTI_POLYGON = z.object({
	type: z.literal('MultiPolygon'),
	coordinates: z.array(z.array(z.array(z.tuple([z.number(), z.number()])))),
})

export type ProjectionEntry = {
	name: string
	family: ProjectionFamily
	/** At unit scale, untranslated and unrotated; strategies borrow its clip */
	projection: GeoProjection
	raw: GeoRawProjection
	/** A raw with a spec `limit` or `front`, unclamped, with the edges it first meets that limit or leaves that front at; a front's limit is Infinity */
	limited?: {
		project: (longitude: number, latitude: number) => readonly [number, number]
		edges: LimitEdges
		limit: number
	}
	aspect: RotationAngles
	/** Where its clip opens the sphere: a circle's rim `rim` radians round its center, `seams` round the net or lobes of a polygon clip, or both; with neither, the antimeridian */
	cut: {
		rim?: number
		/** `middles`: for a banded cut, each polygon's outer ring's band middles */
		seams?: { polygon: z.infer<typeof MULTI_POLYGON>; middles?: readonly (readonly Point[])[] }
	}
}

/** d3-geo-polygon's clips answer `.polygon()` with what they keep; a seamed one answers `.clipAngle()` too */
const POLYGON_CLIP = z.custom<{ polygon: () => unknown; clipAngle?: () => number }>(
	(clip) => typeof clip === 'function' && 'polygon' in clip && typeof clip.polygon === 'function',
)

const cutOf = (projection: GeoProjection, banded = false): ProjectionEntry['cut'] => {
	const clip = POLYGON_CLIP.safeParse(projection.preclip())
	const angle = (clip.success ? clip.data.clipAngle?.() : projection.clipAngle()) ?? 0
	const rim = angle > 0 ? { rim: angle / DEGREES } : {}
	if (!clip.success) return rim
	const polygon = MULTI_POLYGON.parse(clip.data.polygon())
	const middles = banded ? bandMiddles(polygon.coordinates.map((rings) => rings[0] ?? [])) : undefined
	return { ...rim, seams: { polygon, middles } }
}

/** How much `projection` magnifies a small patch of sphere at a point, as a length ratio: 1 everywhere on an equal-area map */
const localScale = (projection: GeoProjection, point: Point) => {
	const h = 1e-3
	return (
		(Math.sqrt(Math.abs(jacobianAt((x, y) => projection([x, y]), point, h)) / Math.cos(point[1] / DEGREES)) / (2 * h)) *
		DEGREES
	)
}

/** Radians a traced edge may stray from the straight line between two meridians before the meridian midway is traced too */
const EDGE_TOLERANCE = 1e-3

/** Where a limited raw first meets its limit or leaves its front on each meridian, south of the equator and north, as [longitude, latitude] radians west to east */
export type LimitEdges = readonly [south: readonly Point[], north: readonly Point[]]

/** Where `outside` first holds north and south of the equator on each meridian, traced every 5° of longitude and closer where that edge bends */
const limitEdges = (outside: (longitude: number, latitude: number) => boolean) => {
	const edge = (side: number) => {
		const at = (longitude: number): Point => [
			longitude,
			side * reachAlong((distance) => outside(longitude, side * distance), Math.PI / 2),
		]
		const between = (west: Point, east: Point, depth: number): Point[] => {
			const middle = at((west[0] + east[0]) / 2)
			if (!depth || Math.abs(middle[1] - (west[1] + east[1]) / 2) < EDGE_TOLERANCE) return [west]
			return [...between(west, middle, depth - 1), ...between(middle, east, depth - 1)]
		}
		const coarse = R.range(0, 73).map((step) => at(((step - 36) * Math.PI) / 36))
		return [...R.zip(coarse, coarse.slice(1)).flatMap(([west, east]) => between(west, east, 7)), ...coarse.slice(-1)]
	}
	return [edge(-1), edge(1)] as const
}

/** The latitude `edge` crosses `longitude` at, straight between its points */
export const latitudeAt = (edge: readonly Point[], longitude: number) => {
	const east = R.clamp(
		R.sortedIndexWith(edge, ([x]) => x < longitude),
		{ min: 1, max: edge.length - 1 },
	)
	const [[westX, westY], [eastX, eastY]] = [edge[east - 1] ?? [0, 0], edge[east] ?? [0, 0]]
	return westY + ((longitude - westX) * (eastY - westY)) / (eastX - westX)
}

/** The rotation a catalog projection draws at: its spec's `aspect`, else the one its factory makes it with */
export const aspectOf = (spec: Spec, made?: GeoProjection) => spec.aspect ?? (made ?? spec.make()).rotate()

/** A catalog projection rescaled to a median local scale of 1 near its center, so no end swamps a blend; kept in `built`, the caller's, since polyhedral ones fold their nets as they build */
export const resolveProjectionEntry = (name: string, built: Map<string, ProjectionEntry>) => {
	const cached = built.get(name)
	if (cached) return cached
	const item = PROJECTION_CATALOG.find((x) => x.name === name)
	if (!item) throw new Error(`No projection named "${name}" in the catalog`)
	const projection = item.spec.make()
	const aspect = aspectOf(item.spec, projection)
	projection.scale(1).translate([0, 0]).center([0, 0]).rotate([0, 0, 0])
	projection.scale(
		1 /
			(R.median(
				R.filter(
					SCALE_SAMPLES.map((point) => localScale(projection, point)),
					Number.isFinite,
				),
			) ?? 1),
	)
	const [[left, top], [right, bottom]] = geoPath(projection).bounds(SPHERE)
	const { limit, front } = item.spec
	const unclamped = (longitude: number, latitude: number) =>
		projection([longitude * DEGREES, latitude * DEGREES]) ?? [NaN, NaN]
	const outside = front
		? (longitude: number, latitude: number) => !front(longitude, latitude)
		: limit === undefined
			? undefined
			: (longitude: number, latitude: number) =>
					unclamped(longitude, latitude).some((value) => !(Math.abs(value) < limit))
	const limited = outside && { project: unclamped, edges: limitEdges(outside), limit: limit ?? Infinity }
	const [minX, maxX] = limit ? [-limit, limit] : [left - (right - left) / 2, right + (right - left) / 2]
	const [minY, maxY] = limit ? [-limit, limit] : [top - (bottom - top) / 2, bottom + (bottom - top) / 2]
	const entry: ProjectionEntry = {
		name,
		family: item.family,
		projection,
		aspect,
		cut: cutOf(projection, item.spec.banded),
		raw: (longitude, latitude) => {
			const [x, y] = unclamped(longitude, latitude)
			return [clampBetween(x, minX, maxX), -clampBetween(y, minY, maxY)]
		},
		limited,
	}
	built.set(name, entry)
	return entry
}
