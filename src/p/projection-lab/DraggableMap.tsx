import { pathRound } from 'https://esm.sh/d3-path'
import React, { useRef } from 'https://esm.sh/react'
import * as R from 'https://esm.sh/remeda'
import type { ProjectionDiagnosis } from './components/GeoMap/GeoMap.diagnose'
import { type ProjectedRun, traceRuns } from './components/GeoMap/GeoMap.draw'
import { HEIGHT, type LAYERS, WIDTH } from './stage'
import type { RotationAngles } from './utils/rotation.utils'

export const svgPath = (runs: readonly ProjectedRun[], digits?: number) => traceRuns(runs, pathRound(digits)).toString()

export const Failures = ({ diagnosis }: { diagnosis: ProjectionDiagnosis }) => (
	<>
		<path className='fold' d={diagnosis.folds.map((quad) => `M${quad.join('L')}Z`).join('')} />
		<path className='overlap' d={diagnosis.overlaps.map((quad) => `M${quad.join('L')}Z`).join('')} />
		<path className='tear' d={diagnosis.tears.map((tear) => `M${tear.join('L')}`).join('')} />
	</>
)

/** The blended frame, rotated by dragging; a screen pixel turns the view by `degreesPerPixel` */
export const DraggableMap = (props: {
	drawing: Record<keyof typeof LAYERS, ProjectedRun[]>
	view: RotationAngles
	degreesPerPixel: number
	diagnosis?: ProjectionDiagnosis
	label: string
	onView: (view: RotationAngles) => void
}) => {
	const { drawing, degreesPerPixel } = props
	const pressRef = useRef<{ x: number; y: number; view: RotationAngles }>(null)
	const sphere = svgPath(drawing.sphere)

	return (
		<svg
			viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
			className='lab-map cursor-grab touch-none select-none active:cursor-grabbing'
			role='img'
			aria-label={props.label}
			onPointerDown={(e) => {
				e.currentTarget.setPointerCapture(e.pointerId)
				pressRef.current = { x: e.clientX, y: e.clientY, view: props.view }
			}}
			onPointerMove={(e) => {
				const start = pressRef.current
				if (!start || !e.buttons) return
				const pixels = WIDTH / e.currentTarget.getBoundingClientRect().width
				props.onView([
					start.view[0] + (e.clientX - start.x) * pixels * degreesPerPixel,
					R.clamp(start.view[1] - (e.clientY - start.y) * pixels * degreesPerPixel, { min: -90, max: 90 }),
					start.view[2],
				])
			}}
			onPointerUp={() => (pressRef.current = null)}
		>
			<path className='sphere rim' d={sphere} />
			<path className='graticule' d={svgPath(drawing.graticule)} />
			<path className='land' d={svgPath(drawing.land)} />
			<path className='borders' d={svgPath(drawing.borders)} />
			{props.diagnosis && <Failures diagnosis={props.diagnosis} />}
		</svg>
	)
}
