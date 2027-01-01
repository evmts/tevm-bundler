; z3 verify/graphReadOrder.smt2  (expect three unsat results)
; Check the independent two-hop oracle in src/graphReadOrder.spec.ts.
; Each adjacency row is an arbitrary set of successors. Multiplicity and
; spelling are erased here and checked separately against the JS implementation.
(set-logic QF_BV)
(define-sort Nodes () (_ BitVec 3))
(define-fun empty () Nodes #b000)
(define-fun entry () Nodes #b001)
(define-fun a () Nodes #b010)
(define-fun b () Nodes #b100)
(declare-const from-entry Nodes)
(declare-const from-a Nodes)
(declare-const from-b Nodes)

(define-fun subset ((x Nodes) (y Nodes)) Bool (= (bvand x y) x))
(define-fun successors ((x Nodes)) Nodes
  (bvor (ite (subset entry x) from-entry empty)
        (ite (subset a x) from-a empty)
        (ite (subset b x) from-b empty)))
(define-fun direct () Nodes (bvor entry from-entry))
(define-fun reachable () Nodes (bvor direct (successors from-entry)))

; Reachability is the least successor-closed set containing the entry.
; Seek a violation of containment, closure, or minimality for any of 2^9 graphs.
(declare-const candidate Nodes)
(push)
(assert (or (not (subset entry reachable))
            (not (subset (successors reachable) reachable))
            (and (subset entry candidate)
                 (subset (successors candidate) candidate)
                 (not (subset reachable candidate)))))
(check-sat)
(pop)

; After reading distinct direct dependencies in declaration order, the
; indirect suffix of a read-once traversal cannot contain two different IDs.
; Thus the oracle needs no tie-breaker for the order of processing siblings.
(define-fun indirect () Nodes (bvand reachable (bvnot direct)))
(push)
(assert (not (or (= indirect empty) (= indirect a) (= indirect b))))
(check-sat)
(pop)

; A missing file has no observable outgoing edges. Erasing those edges must
; preserve whether any read fails, and the entire reachable set on success.
; Entry is supplied in memory, independent of which files are on disk.
(declare-const disk Nodes)
(define-fun available () Nodes (bvor entry disk))
(define-fun observable () Nodes (bvor direct (successors (bvand from-entry available))))
(push)
(assert (or (distinct (subset reachable available) (subset observable available))
            (and (subset observable available) (distinct reachable observable))))
(check-sat)
(pop)
