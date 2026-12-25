// Compares the import graph an arm produced with the known-correct graph, per entry contract.

/**
 * green  every import reaches the correct file, or a byte-identical copy used consistently
 * red    at least one import does not resolve, so the build stops
 * wrong  everything resolves but some import reaches different source: a silent error
 */
export const scoreEntry = (entry, armGraph, truthGraph, store) => {
	if (!armGraph) return 'red'
	const seen = new Set()
	const chosen = new Map([[entry, entry]])
	const stack = [[entry, entry]]
	let red = false
	while (stack.length) {
		const [a, t] = stack.pop()
		if (seen.has(`${a}\0${t}`)) continue
		seen.add(`${a}\0${t}`)
		const truthEdges = truthGraph.get(t) ?? []
		for (const [i, edge] of (armGraph.get(a) ?? []).entries()) {
			const expected = truthEdges[i]?.to
			if (!edge.to) {
				red = true
				continue
			}
			if (!expected || store.get(edge.to).text !== store.get(expected).text) return 'wrong'
			if ((chosen.get(expected) ?? edge.to) !== edge.to) return 'wrong'
			chosen.set(expected, edge.to)
			stack.push([edge.to, expected])
		}
	}
	return red ? 'red' : 'green'
}

export const tally = (entries, armGraph, truthGraph, store) => {
	const counts = { green: 0, red: 0, wrong: 0 }
	for (const entry of entries) counts[scoreEntry(entry, armGraph, truthGraph, store)]++
	return counts
}
