import type { GeoRawProjection } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { DEGREES } from '../../utils/rotation.utils'
import { jacobianAt, reachAlong } from './GeoMap.utils'

/** Short of π, so the antimeridian's own points land on their side's edge, not on an azimuthal's antipode */
export const FAR = Math.PI - 1e-6
/** Latitudes the lune's fold search walks, short of the poles where many raws degenerate */
const LUNE_LATITUDES = R.range(-8, 9).map((step) => (step * 10) / DEGREES)
const CONTOUR_STEP = 5
export const CONTOUR_LATITUDES = R.range(0, 180 / CONTOUR_STEP).map((step) => (step + 0.5) * CONTOUR_STEP - 90)
const CAP_AZIMUTHS = R.range(0, 24).map((step) => (step * 15) / DEGREES)
/** Radians either side of a point the fold test reads a blend at */
export const FOLD_STEP = 1e-5
/** Radians a fold must still hold past where a walk reads it: across a seam the stencil reads one only while it straddles, 2 FOLD_STEP wide, and a turning frame swept Interrupted sinusoidal's seam over a sample at t = 1/8, 3/8…, slitting Mercator's land */
const FOLD_PAST = 4 * FOLD_STEP

/** The center and 8 points 0.2 rad round it: a seam through the center alone, as Cubic's at its 120° aspect within 3e-6 of its end, flipped the reference and cut the whole map */
const ORIENTATION_POINTS = [
	[0, 0],
	...R.range(0, 8).map((step) => [0.2 * Math.cos(step * (Math.PI / 4)), 0.2 * Math.sin(step * (Math.PI / 4))]),
] as const

/** Radians a stencil arm must span before a jump can be told from a collapse to a point */
const JUMP_FLOOR = 1e-9
/** The ratio of an arm's span at a stencil step to its span at half the step that a continuous raw keeps: 2 where smooth, up to 4 at a stationary point, √2 at a √-tip such as a pole */
const SMOOTH_RATIOS = [1.2, 6] as const

/**
 * Whether `raw` jumps across a stencil `FOLD_STEP` wide at a point, as across a cut: an arm that lands on another side of one spans as far at half the step, so a smooth raw's ratio of the two leaves SMOOTH_RATIOS
 * - a jump is a cut, never a fold: a polyhedral end's own seam along a sample's parallel (Dodecahedral's, along its equator past 159°) read a fold over its whole length, cutting the end's own picture short at its end (Littrow → Dodecahedral, Cap: reach 159° at t = 1 - 1e-8)
 */
const jumpsAt = (raw: GeoRawProjection, longitude: number, latitude: number) => {
	const center = raw(longitude, latitude)
	const span = ([x = 0, y = 0]: readonly number[]) => Math.hypot(x - center[0], y - center[1])
	return [
		[FOLD_STEP, 0],
		[-FOLD_STEP, 0],
		[0, FOLD_STEP],
		[0, -FOLD_STEP],
	].some(([east = 0, north = 0]) => {
		const full = span(raw(longitude + east, latitude + north))
		if (!(full > JUMP_FLOOR)) return false
		const ratio = full / span(raw(longitude + east / 2, latitude + north / 2))
		return !(ratio >= SMOOTH_RATIOS[0]) || !(ratio <= SMOOTH_RATIOS[1])
	})
}

/**
 * Whether `raw` folds (or fails) at a point, judged against the orientation most points round the center have; a collapse to zero area, as where both ends hold a latitude, draws nothing to fold
 * - never across a jump (`jumpsAt`), a cut that the blend's picture ends on and no fold
 * - never where the stencil reaches past ±π, where no raw is read: Ginzburg IX's raw wrapped there and read a fold 1.2e-5 short of Cubic's slit, cutting a meridian 1e-6 short of Cubic's end
 */
const foldTest = (raw: GeoRawProjection) => {
	const area = (longitude: number, latitude: number) => jacobianAt(raw, [longitude, latitude], FOLD_STEP)
	const sign =
		Math.sign(
			R.sumBy(ORIENTATION_POINTS, ([longitude = 0, latitude = 0]) => Math.sign(area(longitude, latitude)) || 0),
		) || 1
	return (longitude: number, latitude: number) => {
		if (Math.abs(longitude) + FOLD_STEP > Math.PI) return false
		const signed = area(longitude, latitude) * sign
		// Off the map (NaN) folds; a negative area across a jump does not
		return Number.isNaN(signed) || (signed < 0 && !jumpsAt(raw, longitude, latitude))
	}
}

/** Where `keeps` holds everywhere */
type Keeps = (longitude: number, latitude: number) => boolean

/** `blend`'s fold test read only where `keeps` holds: a fold outside it is hidden, and the cut that hides it cuts it elsewhere */
const foldsKept = (blend: GeoRawProjection, keeps?: Keeps) => {
	const foldsAnywhere = foldTest(blend)
	return keeps
		? (longitude: number, latitude: number) => keeps(longitude, latitude) && foldsAnywhere(longitude, latitude)
		: foldsAnywhere
}

/**
 * The longitude where the blend first folds, at any latitude, where `keeps` holds, and no farther than `cap`
 * - a fold where `atRim` holds is not one: it is the rim's own, where its raw turns back, which the rim's clip cuts. Read, it cropped the end's disc to its narrowest parallel, or to nothing where a parallel lies past the rim and the blend folds on all of it (Satellite's, from t = 1e-6: a frame fit with scale -0 and translate NaN)
 * - judged where the first fold lies, since `keeps` gating the walk steps over the narrow band a fold keeps inside a rim, and so over Craig's
 * - `cap` is where the rims' discs end, which the lune cuts at: a clip circle a hair wider than a rim's own draws its tails beyond it, 136 px (Bromley → Craig)
 * - the walks run to `FAR`, never to `cap`: the walk's samples run to its limit, and a fold sliver between two of them is read where the bisection lands, so a limit of `cap` moved Orthographic → Azimuthal equal-area's reach 0.03° and popped it 4.3 px
 */
export const luneReach = (blend: GeoRawProjection, keeps?: Keeps, atRim?: Keeps, cap = FAR) => [
	() => {
		const folds = foldsKept(blend, keeps)
		const walk = (side: number, latitude: number, nearest: number) => {
			const reach = reachAlong((distance) => folds(side * distance, latitude), nearest, FOLD_PAST)
			return reach < nearest && atRim?.(side * reach, latitude) ? nearest : reach
		}
		return Math.min(
			cap,
			LUNE_LATITUDES.reduce(
				(nearest, latitude) => Math.min(walk(1, latitude, nearest), walk(-1, latitude, nearest)),
				FAR,
			),
		)
	},
]

/** Where the blend first folds west, then east, of the central meridian at each contour latitude; folds outside what `keeps` holds are cut elsewhere */
export const contourReaches = (blend: GeoRawProjection, keeps?: Keeps) => {
	const folds = foldsKept(blend, keeps)
	return [-1, 1].flatMap((side) =>
		CONTOUR_LATITUDES.map(
			(latitude) => () => reachAlong((distance) => folds(side * distance, latitude / DEGREES), FAR, FOLD_PAST),
		),
	)
}

/** The nearest fold in any direction from the center, or nearer, at `rims`, where `keeps` holds */
export const capRadius = (blend: GeoRawProjection, rims: readonly number[], keeps?: Keeps) => [
	() => {
		const folds = foldsKept(blend, keeps)
		return CAP_AZIMUTHS.reduce(
			(nearest, azimuth) =>
				reachAlong(
					(distance) =>
						folds(
							Math.atan2(Math.sin(distance) * Math.sin(azimuth), Math.cos(distance)),
							Math.asin(Math.sin(distance) * Math.cos(azimuth)),
						),
					nearest,
					FOLD_PAST,
				),
			Math.min(Math.PI - 1e-3, ...rims),
		)
	},
]
