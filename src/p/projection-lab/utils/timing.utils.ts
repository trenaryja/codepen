export const smoothstep = (x: number) => x * x * (3 - 2 * x)
/** Inverse of smoothstep, so play resumes from wherever the slider sits */
export const unsmoothstep = (y: number) => 0.5 - Math.sin(Math.asin(1 - 2 * y) / 3)

/**
 * Calls `step` with each animation frame's time until it returns false; the result cancels
 * - kept out of components and hooks: the React Compiler skips one whose callback schedules itself by name ("Expected value kind to be initialized")
 */
export const eachFrame = (step: (time: number) => boolean) => {
	let frame = requestAnimationFrame(function loop(time) {
		if (step(time)) frame = requestAnimationFrame(loop)
	})
	return () => cancelAnimationFrame(frame)
}

/** `make`'s result and the ms it took */
export const timed = <T>(make: () => T) => {
	const start = performance.now()
	return { value: make(), ms: performance.now() - start }
}
