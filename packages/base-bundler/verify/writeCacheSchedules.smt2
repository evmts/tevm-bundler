; Schedule reduction for the test oracle in src/writeCacheSchedules.spec.ts.
; Run with z3. Expected answers are sat (consistent domain), then unsat.
; This lemma concerns observations after promise reactions have drained.
; The JavaScript implementation is exercised separately by the finite tests.
(set-logic QF_LIRA)

; Four initially pending operations complete at arbitrary distinct times.
; The observer can sample before, at, between or after the completions.
(declare-const abi Real)
(declare-const dts Real)
(declare-const bytecode Real)
(declare-const mjs Real)
(declare-const now Real)
(declare-const failAbi Bool)
(declare-const failDts Bool)
(declare-const failBytecode Bool)
(declare-const failMjs Bool)
(assert (distinct abi dts bytecode mjs))
(check-sat)

; The number completed by t is both an event's one-based rank (at its
; completion time) and the length of the observed prefix (at sample time).
(define-fun countAt ((t Real)) Int
  (+ (ite (<= abi t) 1 0) (ite (<= dts t) 1 0)
     (ite (<= bytecode t) 1 0) (ite (<= mjs t) 1 0)))
(define-fun k () Int (countAt now))

; Results are pending (0), fulfilled (1), artifact error (2), sidecar error (3).
; In time order, a failure settles the pair at once. A success leaves it
; waiting for the second event, whose outcome then settles the pair.
(define-fun chronological ((first Real) (second Real) (badFirst Bool)
                           (badSecond Bool) (errFirst Int) (errSecond Int)) Int
  (ite (< now first) 0
    (ite badFirst errFirst
      (ite (< now second) 0 (ite badSecond errSecond 1)))))
(define-fun timed ((a Real) (b Real) (badA Bool) (badB Bool)) Int
  (ite (< a b) (chronological a b badA badB 2 3)
               (chronological b a badB badA 3 2)))

; The discrete oracle selects the earliest failed member of the prefix.
; Without one it succeeds exactly when both members are present.
(define-fun projected ((a Int) (b Int) (badA Bool) (badB Bool)) Int
  (let ((failedA (and (<= a k) badA)) (failedB (and (<= b k) badB)))
    (ite (and failedA failedB) (ite (< a b) 2 3)
      (ite failedA 2 (ite failedB 3 (ite (and (<= a k) (<= b k)) 1 0))))))
(define-fun agrees ((a Real) (b Real) (badA Bool) (badB Bool)) Bool
  (= (timed a b badA badB) (projected (countAt a) (countAt b) badA badB)))
(define-fun inRange ((t Real)) Bool (<= 1 (countAt t) 4))

; Seek an observation that cannot be represented by one of the 24 orders
; and five prefix lengths, or where projection changes either result.
(assert (not (and
  (inRange abi) (inRange dts) (inRange bytecode) (inRange mjs)
  (distinct (countAt abi) (countAt dts) (countAt bytecode) (countAt mjs))
  (<= 0 k 4)
  (agrees abi dts failAbi failDts)
  (agrees bytecode mjs failBytecode failMjs))))
(check-sat)
