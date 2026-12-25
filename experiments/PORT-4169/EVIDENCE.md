# Solidity watch and build measurements

Compared with `d967a8fc2cb4131ea44c42ede222133ba9324f7b` on a disposable four-vCPU Linux worker with pnpm 12.30.1.
The runner used Node 26.5.0, below the repository's requested 26.15.1. Repeat the [commands](README.md#run) on the supported version before adoption.

All 12 tests passed on the formatted patch, including recovery after fixing a broken dependency and creating a missing file.
The maintained plugin missed the repair in the negative control within the test timeout.
Biome passed. The timing run preceded final formatting and a let-to-const cleanup.

The fixtures use real solc and esbuild on synthetic projects with a shared base and up to 40 additional OpenZeppelin-derived contracts.
Each trial rotates arm order in the same directory. Separate disables batching. Live uses one worker unless specified.
Output hashes cover cold and warm starts and the restored source, not each intermediate edit.
These small samples show variation and cannot predict application-wide speedups.
For example, on a single import the median shared edit took 21 ms versus 19 ms for the maintained plugin.

```text
node v26.5.0, 4 x AMD EPYC, 3 runs, 3 edits per run

1 Solidity imports, ms as median [min-max], all arms byte-identical in 3/3 runs
┌─────────────────┬────────────────────┬──────────────────┬───────────────────┬──────────────────┬─────────────────┬─────────────────────┬─────────────────┐
│ (index)         │ cold start         │ warm start       │ edit one contract │ edit shared file │ nothing changed │ longest stall, cold │ RSS MB          │
├─────────────────┼────────────────────┼──────────────────┼───────────────────┼──────────────────┼─────────────────┼─────────────────────┼─────────────────┤
│ maintained      │ '1037 [1028-1216]' │ '942 [923-1028]' │ '26 [19-163]'     │ '19 [16-23]'     │ '9 [9-10]'      │ '128 [123-129]'     │ '292 [269-294]' │
│ separate        │ '854 [847-1029]'   │ '51 [43-60]'     │ '26 [22-962]'     │ '22 [19-26]'     │ '6 [6-6]'       │ '9 [7-9]'           │ '289 [289-290]' │
│ live            │ '912 [860-941]'    │ '51 [47-54]'     │ '26 [20-175]'     │ '21 [18-27]'     │ '5 [5-6]'       │ '12 [10-12]'        │ '288 [287-288]' │
│ live, 3 workers │ '839 [819-880]'    │ '44 [42-51]'     │ '27 [20-153]'     │ '21 [16-22]'     │ '4 [4-5]'       │ '9 [8-12]'          │ '287 [287-290]' │
└─────────────────┴────────────────────┴──────────────────┴───────────────────┴──────────────────┴─────────────────┴─────────────────────┴─────────────────┘

9 Solidity imports, ms as median [min-max], all arms byte-identical in 3/3 runs
┌─────────────────┬────────────────────┬────────────────────┬───────────────────┬──────────────────┬─────────────────┬─────────────────────┬─────────────────┐
│ (index)         │ cold start         │ warm start         │ edit one contract │ edit shared file │ nothing changed │ longest stall, cold │ RSS MB          │
├─────────────────┼────────────────────┼────────────────────┼───────────────────┼──────────────────┼─────────────────┼─────────────────────┼─────────────────┤
│ maintained      │ '2161 [1984-2165]' │ '1022 [1014-1024]' │ '59 [54-203]'     │ '853 [759-1031]' │ '41 [33-42]'    │ '309 [298-467]'     │ '420 [387-420]' │
│ separate        │ '1795 [1733-2114]' │ '56 [54-58]'       │ '29 [23-854]'     │ '783 [731-990]'  │ '10 [10-12]'    │ '9 [9-9]'           │ '385 [381-402]' │
│ live            │ '1486 [1452-1561]' │ '54 [48-54]'       │ '26 [22-168]'     │ '493 [430-631]'  │ '9 [8-10]'      │ '10 [10-11]'        │ '353 [349-380]' │
│ live, 3 workers │ '1275 [1193-1276]' │ '56 [48-57]'       │ '27 [21-142]'     │ '293 [262-1101]' │ '9 [9-10]'      │ '9 [7-9]'           │ '544 [540-550]' │
└─────────────────┴────────────────────┴────────────────────┴───────────────────┴──────────────────┴─────────────────┴─────────────────────┴─────────────────┘

41 Solidity imports, ms as median [min-max], all arms byte-identical in 3/3 runs
┌─────────────────┬────────────────────┬────────────────────┬───────────────────┬────────────────────┬─────────────────┬─────────────────────┬─────────────────┐
│ (index)         │ cold start         │ warm start         │ edit one contract │ edit shared file   │ nothing changed │ longest stall, cold │ RSS MB          │
├─────────────────┼────────────────────┼────────────────────┼───────────────────┼────────────────────┼─────────────────┼─────────────────────┼─────────────────┤
│ maintained      │ '5286 [5247-5300]' │ '1232 [1230-1289]' │ '237 [198-373]'   │ '4106 [3960-4633]' │ '181 [165-182]' │ '1585 [1119-1620]'  │ '520 [496-522]' │
│ separate        │ '5091 [4932-5128]' │ '82 [81-82]'       │ '33 [31-892]'     │ '3902 [3726-4237]' │ '25 [19-30]'    │ '6 [6-7]'           │ '452 [437-461]' │
│ live            │ '2204 [2091-2216]' │ '89 [82-96]'       │ '33 [27-160]'     │ '1201 [1093-1376]' │ '18 [17-24]'    │ '8 [8-9]'           │ '406 [402-431]' │
│ live, 3 workers │ '1728 [1655-1808]' │ '77 [77-96]'       │ '34 [28-154]'     │ '855 [701-1575]'   │ '21 [19-25]'    │ '10 [10-17]'        │ '810 [789-820]' │
└─────────────────┴────────────────────┴────────────────────┴───────────────────┴────────────────────┴─────────────────┴─────────────────────┴─────────────────┘
```
