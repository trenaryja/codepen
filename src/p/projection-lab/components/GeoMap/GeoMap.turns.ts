import { type RotationAngles, composeRotations, invertRotation, slerpRotation } from '../../utils/rotation.utils'
import { type FrameAt, type Prepare, type ProjectionPair, project } from './GeoMap.cuts.plane'
import { aimed, frameOf, restClip, settledOn } from './GeoMap.ends'
import type { TurnKey } from './GeoMap.interpolate'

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
export const turnsBetween = (from: RotationAngles, to: RotationAngles) =>
	composeRotations(to, invertRotation(from)).some((part) => Math.abs(part) > 1e-9)

/** `cut` with the aspect turning during the blend, or in a half of its own `turn` puts before or after it, inside the end it leaves from or arrives at */
export const timed = (cut: { prepare: Prepare }, turn: TurnKey) => (pair: ProjectionPair) => {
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
						composeRotations(settledOn(end, slerpRotation(from.aspect, to.aspect, first ? 2 * t : 2 * t - 1)), view),
						restClip(end),
					),
					notes: ['turning'],
				}
	const readUntil = (deadline: number, t?: number) =>
		t === undefined ? blend.readUntil(deadline) : !blending(t) || blend.readUntil(deadline, blendT(t))
	return Object.assign(draw, { readUntil })
}
