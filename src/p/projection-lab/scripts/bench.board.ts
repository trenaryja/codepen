import * as R from 'https://esm.sh/remeda'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { localFileName } from '../../../pen-local'
import { BOARD, type Board, STATUSES, pairKey, pairsOf } from '../Board.status'
import { type Summary, pickPerPair } from './bench.report'

const BOARD_FILE = join(import.meta.dir, '..', localFileName(BOARD))

/** A summary without its frames, which a full matrix can't hold in memory */
export const compact = ({ frames: _frames, ...summary }: Summary) => summary
type Compact = ReturnType<typeof compact>

const round = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places

const boardOf = (units: readonly Compact[]) => {
	const picks = pickPerPair(units)
	return {
		at: new Date().toISOString(),
		pairs: R.mapValues(R.groupBy(units, pairKey), (tried, key) => ({
			pick: picks[key]?.strategy ?? null,
			tried: R.fromEntries(
				tried.map((x) => [
					x.strategy,
					{
						cost: x.error ? null : round(x.cost, 4),
						bad: x.badFrames,
						open: x.openFrames,
						pops: x.searched
							? R.values(R.groupBy(x.pops, (pop) => pop.where)).map((group) => ({
									where: group[0].where,
									count: group.length,
									px: round(Math.max(...group.map((pop) => pop.px)), 1),
								}))
							: null,
						ms: x.frameMs.length ? round(R.median(x.frameMs) ?? NaN, 1) : null,
						...(x.error && { error: x.error }),
					},
				]),
			),
		})),
	} satisfies Board
}

/** Writes the pen's board, which the dev server pushes to an open board tab, and returns each status's count before verdicts */
export const writeBoard = (units: readonly Compact[]) => {
	const board = boardOf(units)
	writeFileSync(BOARD_FILE, JSON.stringify(board))
	const counts = R.countBy(pairsOf({ cells: board.pairs }), (x) => x.status)
	return R.keys(STATUSES)
		.map((status) => `${status} ${counts[status] ?? 0}`)
		.join(' · ')
}
