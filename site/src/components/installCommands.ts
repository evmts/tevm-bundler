export const MANAGERS = {
	npm: 'npm install --save-dev @tevm/vite-plugin @tevm/ts-plugin',
	pnpm: 'pnpm add --save-dev @tevm/vite-plugin @tevm/ts-plugin',
	yarn: 'yarn add --dev @tevm/vite-plugin @tevm/ts-plugin',
	bun: 'bun add --dev @tevm/vite-plugin @tevm/ts-plugin',
} as const

export const DEFAULT_MANAGER = 'npm' satisfies keyof typeof MANAGERS
