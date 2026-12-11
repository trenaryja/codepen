import { geoClipAntimeridian, geoClipCircle } from 'https://esm.sh/d3-geo'
import type { RotationAngles } from '../../utils/rotation.utils'
import type { Clip } from './GeoMap.clip'
import { polygonClip, within } from './GeoMap.clip'
import { type Prepare, interpolate, lerped, lune, projectBlend } from './GeoMap.cuts.plane'
import { type Aimed, type Frame, frameSlit, regionClip, rimRadius } from './GeoMap.ends'
import { FAR } from './GeoMap.folds'
import { boxedIn, extentOf, finiteLimit, lerpBox, lerpSqueezed } from './GeoMap.plane'

/** PROTOTYPE: an end that shows less than the whole sphere, each point past what it shows held on its edge: its map has no place there, so a point takes one of its edge's, as `tucked` moves it */
export const edgeHeld = (end: Aimed): Aimed => (end.tucked ? { ...end, raw: end.tucked } : end)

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
export const horizonCut: Prepare = (pair, frameAt) => {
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
