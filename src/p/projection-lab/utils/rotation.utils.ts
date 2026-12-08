/** A d3 rotation, `[λ, φ, γ]` in degrees: spin about the poles, tilt, then roll about the view axis */
export type RotationAngles = [number, number, number]
type Versor = [number, number, number, number]

/** Degrees per radian */
export const DEGREES = 180 / Math.PI

const toVersor = ([lambda, phi, gamma]: RotationAngles): Versor => {
	const [sinL, cosL] = [Math.sin(lambda / DEGREES / 2), Math.cos(lambda / DEGREES / 2)]
	const [sinP, cosP] = [Math.sin(phi / DEGREES / 2), Math.cos(phi / DEGREES / 2)]
	const [sinG, cosG] = [Math.sin(gamma / DEGREES / 2), Math.cos(gamma / DEGREES / 2)]
	return [
		cosL * cosP * cosG + sinL * sinP * sinG,
		sinL * cosP * cosG - cosL * sinP * sinG,
		cosL * sinP * cosG + sinL * cosP * sinG,
		cosL * cosP * sinG - sinL * sinP * cosG,
	]
}

const wrapped = (degrees: number) => degrees - 360 * Math.round(degrees / 360)

/** λ, γ from half-angle sum and difference: at φ = ±90° the noisy half cancels out of the λ ∓ γ d3 draws; the textbook atan2 pair turned Peirce 55° off */
const toAngles = ([a, b, c, d]: Versor): RotationAngles => {
	const [difference, sum] = [Math.atan2(b - d, a + c), Math.atan2(b + d, a - c)]
	return [
		wrapped((sum + difference) * DEGREES),
		(2 * Math.atan2(Math.hypot(a + c, b - d), Math.hypot(a - c, b + d)) - Math.PI / 2) * DEGREES,
		wrapped((sum - difference) * DEGREES),
	]
}

const multiply = ([a1, b1, c1, d1]: Versor, [a2, b2, c2, d2]: Versor): Versor => [
	a1 * a2 - b1 * b2 - c1 * c2 - d1 * d2,
	a1 * b2 + b1 * a2 + c1 * d2 - d1 * c2,
	a1 * c2 - b1 * d2 + c1 * a2 + d1 * b2,
	a1 * d2 + b1 * c2 - c1 * b2 + d1 * a2,
]

/** `inner`, then `outer`, as one rotation */
export const composeRotations = (outer: RotationAngles, inner: RotationAngles) =>
	toAngles(multiply(toVersor(outer), toVersor(inner)))

export const invertRotation = (rotation: RotationAngles) => {
	const [a, b, c, d] = toVersor(rotation)
	return toAngles([a, -b, -c, -d])
}

/** The shortest turn from `from` to `to`, `t` of the way */
export const slerpRotation = (from: RotationAngles, to: RotationAngles, t: number) => {
	const [a1, b1, c1, d1] = toVersor(from)
	const [a2, b2, c2, d2] = toVersor(to)
	const dot = a1 * a2 + b1 * b2 + c1 * c2 + d1 * d2
	const angle = Math.acos(Math.min(1, Math.abs(dot)))
	if (angle < 1e-9) return from
	const weightFrom = Math.sin((1 - t) * angle) / Math.sin(angle)
	// q and −q are the same turn; the sign picks the short way round
	const weightTo = ((dot < 0 ? -1 : 1) * Math.sin(t * angle)) / Math.sin(angle)
	return toAngles([
		weightFrom * a1 + weightTo * a2,
		weightFrom * b1 + weightTo * b2,
		weightFrom * c1 + weightTo * c2,
		weightFrom * d1 + weightTo * d2,
	])
}
