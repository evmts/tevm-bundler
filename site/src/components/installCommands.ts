export const MANAGERS = {
	npm: 'npm install --save-dev @tevm/vite-plugin @tevm/ts-plugin\nnpm install @tevm/contract',
	pnpm: 'pnpm add --save-dev @tevm/vite-plugin @tevm/ts-plugin\npnpm add @tevm/contract',
	yarn: 'yarn add --dev @tevm/vite-plugin @tevm/ts-plugin\nyarn add @tevm/contract',
	bun: 'bun add --dev @tevm/vite-plugin @tevm/ts-plugin\nbun add @tevm/contract',
} as const

export const DEFAULT_MANAGER = 'npm' satisfies keyof typeof MANAGERS
