import { ThemeProvider } from 'https://esm.sh/@trenaryja/ui'
import { debounce, useQueryState } from 'https://esm.sh/nuqs'
import { NuqsAdapter } from 'https://esm.sh/nuqs/adapters/react'
import React from 'https://esm.sh/react'
import { createRoot } from 'https://esm.sh/react-dom/client'
import { Board } from './Board'
import { Lab } from './Lab'
import { Review } from './Review'
import { SETUP } from './setup'
import { Shuffle } from './Shuffle'

const MODE_VIEWS = { lab: Lab, shuffle: Shuffle, board: Board, review: Review }

const App = () => {
	const [mode] = useQueryState('mode', SETUP.mode)
	const View = MODE_VIEWS[mode]
	return <View />
}

const root = document.getElementById('root')
if (!root) throw new Error('#root is missing from index.html')
createRoot(root).render(
	<ThemeProvider>
		{/* Playback and drags set state every frame; the URL catches up once they rest, under browsers' history rate limits */}
		<NuqsAdapter defaultOptions={{ limitUrlUpdates: debounce(250) }}>
			<App />
		</NuqsAdapter>
	</ThemeProvider>,
)
