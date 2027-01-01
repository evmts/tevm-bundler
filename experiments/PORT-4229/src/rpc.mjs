/** JSON-RPC over stdio with LSP framing. */
export const createRpc = (input, output, handlers) => {
	let buffer = Buffer.alloc(0)
	const send = (message) => {
		const body = JSON.stringify({ jsonrpc: '2.0', ...message })
		output.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
	}
	const dispatch = ({ id, method, params }) => {
		if (!method) return
		const handler = handlers[method]
		if (id === undefined) {
			handler?.(params)
			return
		}
		if (!handler) {
			send({ id, error: { code: -32601, message: `Unsupported method ${method}` } })
			return
		}
		try {
			send({ id, result: handler(params) ?? null })
		} catch (error) {
			// 1. A failed request must never take the session down. 2. The message is what the editor shows.
			send({ id, error: { code: -32803, message: error.message } })
		}
	}
	input.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk])
		for (;;) {
			const headerEnd = buffer.indexOf('\r\n\r\n')
			if (headerEnd < 0) return
			const length = /Content-Length: (\d+)/i.exec(buffer.toString('ascii', 0, headerEnd))
			const end = headerEnd + 4 + Number(length?.[1] ?? 0)
			if (buffer.length < end) return
			const body = buffer.toString('utf8', headerEnd + 4, end)
			buffer = buffer.subarray(end)
			if (body) dispatch(JSON.parse(body))
		}
	})
	return { notify: (method, params) => send({ method, params }) }
}

export const createPositions = (text) => {
	const lines = [0]
	for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines.push(i + 1)
	return {
		offset: ({ line, character }) => Math.min((lines[line] ?? text.length) + character, text.length),
		position: (offset) => {
			let low = 0
			let high = lines.length - 1
			while (low < high) {
				const middle = (low + high + 1) >> 1
				if (lines[middle] <= offset) low = middle
				else high = middle - 1
			}
			return { line: low, character: offset - lines[low] }
		},
	}
}
