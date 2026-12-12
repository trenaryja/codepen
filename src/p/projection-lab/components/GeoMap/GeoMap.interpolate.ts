import * as R from 'https://esm.sh/remeda'
import type { RotationAngles } from '../../utils/rotation.utils'
import { edgeHeld, horizonCut } from './GeoMap.cuts.limited'
import {
	bothCuts,
	capCuts,
	clippedTo,
	contour,
	heldOn,
	interpolate,
	KEEPS_MARGIN,
	lerped,
	lune,
	ownCuts,
	shaped,
	type FrameAt,
	type Prepare,
} from './GeoMap.cuts.plane'
import { CONTOUR_LATITUDES, contourReaches, FAR, luneReach } from './GeoMap.folds'
import type { ProjectionEntry } from './GeoMap.projections'
import { timed, turnsBetween } from './GeoMap.turns'

export type { PreparedBlend, ProjectionBlend, ProjectionPair } from './GeoMap.cuts.plane'

/** PROTOTYPE: Both's cuts with every fold reach left open, so the frame is cut to what the ends share alone: each end's domain and rim as it widens away from that end, the whole sphere inside them */
const sharedDomain: Prepare = ({ from, to }, frameAt) =>
	Object.assign(
		(t: number, view: RotationAngles) => {
			const frame = frameAt(from, to, t, view)
			return interpolate(frame, t, (blend) =>
				bothCuts.draw(
					frame,
					blend,
					CONTOUR_LATITUDES.flatMap(() => [FAR, FAR]),
				),
			)
		},
		{ readUntil: () => true },
	)

type Cut = { label: string; blurb: string; prepare: Prepare }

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
	shared: {
		label: 'Shared domain',
		blurb:
			"PROTOTYPE: Raw lerp cut to the domain both ends share, no fold search: an end that shows less than the whole sphere (a limit, a net's lobes, a rim) hides the rest of the blend at its own end, and that part is revealed as its domain widens toward the other end's weight, so the blend never mixes two maps with different domains.",
		prepare: sharedDomain,
	},
	contour: {
		label: 'Contour',
		blurb:
			'The lune with its fold found per latitude and per side, so the edge follows the fold instead of the worst latitude cropping every other.',
		prepare: shaped(clippedTo(contourReaches, contour, KEEPS_MARGIN)),
	},
	cap: {
		label: 'Cap',
		blurb:
			"No cut of its own: a circle clip at the nearest fold in any direction, inside the clip of each seamed or limited end, and the antimeridian's when an end has no rim. Between two rimmed ends it is the circle alone, clean when both raws are seamless (azimuthal to azimuthal).",
		prepare: shaped(capCuts),
	},
	own: {
		label: 'Own cuts',
		blurb:
			"Contour, clipped on one end's own cut instead of the antimeridian and aimed in that end's frame: interrupted maps open along their real seams, polyhedral nets along their edges, closing as that end's weight does so the other end draws whole at its own end. The one end that carries seams is honored (the target's on a tie), and a limited end's domain; a second seamed end's cut isn't.",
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
