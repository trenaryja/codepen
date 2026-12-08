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

/**
 * Whether `raw` folds (or fails) at a point, judged against the orientation most points round the center have; a collapse to zero area, as where both ends hold a latitude, draws nothing to fold
 * - never where the stencil reaches past ±π, where no raw is read: Ginzburg IX's raw wrapped there and read a fold 1.2e-5 short of Cubic's slit, cutting a meridian 1e-6 short of Cubic's end
 */
const foldTest = (raw: GeoRawProjection) => {
	const area = (longitude: number, latitude: number) => jacobianAt(raw, [longitude, latitude], FOLD_STEP)
	const sign =
		Math.sign(
			R.sumBy(ORIENTATION_POINTS, ([longitude = 0, latitude = 0]) => Math.sign(area(longitude, latitude)) || 0),
		) || 1
	return (longitude: number, latitude: number) =>
		Math.abs(longitude) + FOLD_STEP <= Math.PI && !(area(longitude, latitude) * sign >= 0)
}

/** The longitude where the blend first folds, at any latitude */
export const luneReach = (blend: GeoRawProjection) => [
	() => {
		const folds = foldTest(blend)
		return LUNE_LATITUDES.reduce(
			(nearest, latitude) =>
				Math.min(
					reachAlong((distance) => folds(distance, latitude), nearest, FOLD_PAST),
					reachAlong((distance) => folds(-distance, latitude), nearest, FOLD_PAST),
				),
			FAR,
		)
	},
]

/** Where the blend first folds west, then east, of the central meridian at each contour latitude; folds outside what `keeps` holds are cut elsewhere */
export const contourReaches = (blend: GeoRawProjection, keeps = (_longitude: number, _latitude: number) => true) => {
	const foldsAnywhere = foldTest(blend)
	const folds = (longitude: number, latitude: number) =>
		keeps(longitude, latitude) && foldsAnywhere(longitude, latitude)
	return [-1, 1].flatMap((side) =>
		CONTOUR_LATITUDES.map(
			(latitude) => () => reachAlong((distance) => folds(side * distance, latitude / DEGREES), FAR, FOLD_PAST),
		),
	)
}

/** The nearest fold in any direction from the center, or nearer, at `rims` */
export const capRadius = (blend: GeoRawProjection, rims: readonly number[]) => [
	() => {
		const folds = foldTest(blend)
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
