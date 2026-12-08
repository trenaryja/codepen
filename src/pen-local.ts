/** Dev-only JSON files beside a pen, gitignored: the dev server serves `localUrl` (GET, 204 while missing; PUT) and sends `localEvent` when one is written */
export const localFileName = (name: string) => `${name}.local.json`
export const localNameOf = (file: string) => /([\w-]+)\.local\.json$/.exec(file)?.[1]
/** `pen` is `<p|t>/<slug>` */
export const localUrl = (pen: string, name: string) => `/__local/${pen}/${name}`
/** `localUrl` for the pen this page shows */
export const localUrlHere = (name: string) => localUrl(location.pathname.replaceAll(/^\/|\/$/g, ''), name)
export const localEvent = (name: string) => `pen:local:${name}`
