/**
 * The code-map engine's public API: what `lib/codemap/*` (CM2, CM3) and the dashboard's copy
 * (CM4) call. Everything here is pure: objects in, objects and text out. See README.md.
 */
export * from "./contract.mjs";
export { CanonicalError, canonical, chunkRows, encodeObject, filesShardCount, objectKey, pow2ceil, refsShardCount, sha256, shardCount, shardOf, utf8Length } from "./canonical.mjs";
export { cleanObject, cleanProse, cleanRecord, cleanShort, cleanSig, cut, int, trimRecord, validExt } from "./clean.mjs";
export { KIND_ENUM, PROJECT_DESCRIPTION, TOOLS, TOOL_NAMES, checkArgs, toolListEntry } from "./tools.mjs";
export { CODE_NAME_RE, FW_NAME_RE, STOPWORDS, STYLE_NAME_RE, TOKEN_SHAPES, entropy, hasHighEntropyRun, isSpecificWord, nameSegments, parseCandidate, parseNamePath, printableText, promptCandidates, toShort, validBranch, validDefName, validPath, validRefName, validStyleName } from "./names.mjs";
export { isNeverRead, looksSecret, looksTokenShaped, scrubLiterals, scrubProse } from "./secrets.mjs";
export { capEdges, defScores, globalRank, isSpecificName, linkFile, orderByScore, pagerank, seedWeights, specPrior, teleport, toMilli, toRankMicro } from "./rank.mjs";
export { buildLexicon, isGeneratedPath, isTestPath, pathPenalty, searchDefs, tokenize, topFiles } from "./lexical.mjs";
export { Snapshot, SnapshotError, assembleSnapshot, baseName, folderOf, isSecondClass, loadSnapshot, withOverlay } from "./snapshot.mjs";
export { READ_RULE, capText, checkoutNote, formatAge, headerText, noMapText, packRows, sha8, staleNote } from "./render.mjs";
export {
  answerFiles, answerFocus, answerImpact, answerMap, answerOutline, answerPrompt, answerRefs, answerRelated, answerSearch, answerSession,
  answerSubagent, answerSymbol, lexiconOf, makeHeader, matchDefs, rankWith, runTool, runView, sessionChars, siblingsOf, skipPrompt, symbolHit,
  testsReaching, textMatchLines,
} from "./query.mjs";
