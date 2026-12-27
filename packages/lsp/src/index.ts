import { createConnection, createServer, createTypeScriptProject } from '@volar/language-server/node.js'
import ts from 'typescript/lib/tsserverlibrary.js'
import { plugin } from './plugin.js'

const connection = createConnection()
const server = createServer(connection)
const configuration = plugin()

connection.onInitialize((params) =>
	server.initialize(
		params,
		createTypeScriptProject(ts, undefined, () => ({ languagePlugins: configuration.languagePlugins })),
		configuration.servicePlugins,
	),
)
connection.onInitialized(() => {
	server.initialized()
	void server.fileWatcher.watchFiles(configuration.watchFileExtensions.map((extension) => `**/*.${extension}`))
})
connection.onShutdown(() => server.shutdown())
connection.listen()
