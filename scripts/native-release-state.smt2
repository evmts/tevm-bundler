; Prove the index oracle in native-release-state.test.mjs against a short-circuit
; fold over HTTP statuses. Run with z3 -smt2 scripts/native-release-state.smt2.
; An unsat result rules out a mismatch for any finite sequence over 200..599.
; This checks the model. The Node tests exercise the actual script and its I/O.
(set-logic HORN)
; Prefix(length, first 404, first other non-2xx, requests, pending, failed)
; -1 means absent. Indices describe the entire input, even the unrequested suffix.
(declare-rel Prefix (Int Int Int Int Bool Bool))
(declare-rel Bad ())
(declare-var n Int)
(declare-var missing Int)
(declare-var error Int)
(declare-var requests Int)
(declare-var pending Bool)
(declare-var failed Bool)
(declare-var status Int)

(rule (Prefix 0 (- 1) (- 1) 0 false false))
(rule
  (=> (and (Prefix n missing error requests pending failed)
           (<= 200 status) (<= status 599))
      (let ((active (not (or pending failed)))
            (ok (and (<= 200 status) (< status 300))))
        (Prefix (+ n 1)
                (ite (and (= missing (- 1)) (= status 404)) n missing)
                (ite (and (= error (- 1)) (>= status 300) (distinct status 404)) n error)
                (ite active (+ requests 1) requests)
                (or pending (and active (= status 404)))
                (or failed (and active (distinct status 404) (not ok)))))))

; Use the prefix length in place of absent indices before comparing them.
(rule
  (=> (and (Prefix n missing error requests pending failed)
           (let ((m (ite (= missing (- 1)) n missing))
                 (e (ite (= error (- 1)) n error)))
             (let ((stop (ite (< m e) m e)))
               (or (and (= m e) (< m n))
                   (distinct pending (< m e))
                   (distinct failed (< e m))
                   (distinct requests (ite (= stop n) n (+ stop 1)))))))
      Bad))
(query Bad)
