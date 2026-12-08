import { z } from 'zod'

/** A pen's open questions: its `asks` local file; the dev server injects the panel answering them into a pen that has one */
export const ASKS = 'asks'

/** A setup of the pen to see while answering: `query` merged into its URL (an empty value drops the key); with `flip`, `t` toggles between two values */
const sceneSchema = z.object({
	label: z.string(),
	query: z.string(),
	flip: z.tuple([z.number(), z.number()]).optional(),
})

export const asksSchema = z.object({
	asks: z.array(
		z.object({
			id: z.string(),
			question: z.string(),
			detail: z.string().optional(),
			scenes: z.array(sceneSchema).default([]),
			/** Picking one shows its `scene` */
			options: z.array(
				z.object({ id: z.string(), label: z.string(), detail: z.string().optional(), scene: sceneSchema.optional() }),
			),
			answer: z.object({ option: z.string(), note: z.string(), at: z.string() }).optional(),
		}),
	),
})

export type Asks = z.infer<typeof asksSchema>
export type Ask = Asks['asks'][number]
export type Scene = z.infer<typeof sceneSchema>
