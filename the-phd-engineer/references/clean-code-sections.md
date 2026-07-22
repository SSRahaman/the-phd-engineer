# Clean Code — Surgical Section Index

Sub-section-level page map so a lookup lands on the exact passage, not a whole chapter. **PDF page = printed + 31.** Format: *Section — printed (PDF)*. Use `scripts/read_book.sh clean <printed>`.

## Ch.1 · Clean Code — p.1 (32)
There Will Be Code 2 (33) · Bad Code 3 (34) · The Total Cost of Owning a Mess 4 (35) · What Is Clean Code? (voices of the masters) 7 (38) · Schools of Thought 12 (43) · The Boy Scout Rule 14 (45)

## Ch.2 · Meaningful Names — p.17 (48)
Use Intention-Revealing Names 18 (49) · Avoid Disinformation 19 (50) · Make Meaningful Distinctions 20 (51) · Use Pronounceable Names 21 (52) · Use Searchable Names 22 (53) · Avoid Encodings 23 (54) · Avoid Mental Mapping 25 (56) · Class Names / Method Names 25 (56) · Don't Be Cute / Pick One Word per Concept 26 (57) · Use Solution & Problem Domain Names 27 (58) · Add Meaningful Context 27 (58)

## Ch.3 · Functions — p.31 (62)
Small! 34 (65) · Do One Thing 35 (66) · One Level of Abstraction per Function 36 (67) · Switch Statements 37 (68) · Use Descriptive Names 39 (70) · Function Arguments 40 (71) · Have No Side Effects 44 (75) · Command Query Separation 45 (76) · Prefer Exceptions to Returning Error Codes 46 (77) · Don't Repeat Yourself 48 (79) · Structured Programming 48 (79)

## Ch.4 · Comments — p.53 (84)
Comments Do Not Make Up for Bad Code 55 (86) · Good Comments 55 (86) · Bad Comments 59 (90)

## Ch.5 · Formatting — p.75 (106)
Vertical Formatting 76 (107) · The Newspaper Metaphor 77 (108) · Vertical Distance 80 (111) · Horizontal Formatting 85 (116) · Team Rules 90 (121)

## Ch.6 · Objects and Data Structures — p.93 (124)
Data Abstraction 93 (124) · Data/Object Anti-Symmetry 95 (126) · The Law of Demeter 97 (128) · Train Wrecks 98 (129) · Data Transfer Objects 100 (131)

## Ch.7 · Error Handling — p.103 (134)
Use Exceptions Rather Than Return Codes 104 (135) · Write Your Try-Catch-Finally First 105 (136) · Use Unchecked Exceptions 106 (137) · Provide Context with Exceptions 107 (138) · Define Exception Classes by Caller's Needs 107 (138) · Define the Normal Flow 109 (140) · Don't Return Null 110 (141) · Don't Pass Null 111 (142)

## Ch.8 · Boundaries — p.113 (144)
Using Third-Party Code 114 (145) · Exploring and Learning Boundaries 116 (147) · Learning Tests Are Better Than Free 118 (149) · Clean Boundaries 120 (151)

## Ch.9 · Unit Tests — p.121 (152)
The Three Laws of TDD 122 (153) · Keeping Tests Clean 123 (154) · Clean Tests 124 (155) · One Assert per Test 130 (161) · F.I.R.S.T. 132 (163)

## Ch.10 · Classes — p.135 (166)
Class Organization 136 (167) · Classes Should Be Small! 136 (167) · The Single Responsibility Principle 138 (169) · Cohesion 140 (171) · Organizing for Change 147 (178) · Isolating from Change 149 (180)

## Ch.11 · Systems — p.153 (184)
Separate Constructing a System from Using It 154 (185) · Separation of Main 155 (186) · Factories 155 (186) · Dependency Injection 157 (188) · Scaling Up 157 (188) · Cross-Cutting Concerns 160 (191) · Test Drive the System Architecture 166 (197)

## Ch.12 · Emergence — p.171 (202)
Runs All the Tests 172 (203) · Refactoring 172 (203) · No Duplication 173 (204) · Expressive 175 (206) · Minimal Classes and Methods 176 (207)

## Ch.13 · Concurrency — p.177 (208)
Why Concurrency? 178 (209) · Challenges 180 (211) · Concurrency Defense Principles (SRP, limit scope, copies, independence) 180 (211) · Know Your Execution Models (Producer-Consumer, Readers-Writers, Dining Philosophers) 183 (214) · Keep Synchronized Sections Small 185 (216) · Testing Threaded Code 186 (217)

## Ch.14 · Successive Refinement — p.193 (224)
Args Implementation 194 (225) · Args: The Rough Draft 201 (232) · String Arguments 214 (245) — *a worked before/after refactor; read it to watch the discipline in motion*

## Ch.16 · Refactoring SerialDate — p.267 (298)
First, Make It Work 268 (299) · Then Make It Right 270 (301) — *a full real-world refactor of legacy code*

## Ch.17 · Smells and Heuristics — p.285 (316)
Full item-by-item catalog is in **`review-checklist.md`**.

## Appendix A · Concurrency II — p.317 (348)
Client/Server Example 317 (348) · Possible Paths of Execution 321 (352) · Dependencies Between Methods Can Break Concurrent Code 329 (360) · Increasing Throughput 333 (364) · Deadlock (and how to break it) 335 (366)
