/** Applies to custom prompts and previously created projects too. */
export const DOC_RULE = "For every feature change, create, update or remove the relevant Markdown in `phd documentation/dev documentation` and `phd documentation/user documentation`. Refresh UI images in `user documentation/screen shots`. Run `phd docs sync` in Git and verify both copies. Review removals before using `phd docs sync --delete`. Preserve newer cloud versions.";
export const DOC_FETCH = "Check developer and user docs after this fetch. Update both for changed features, remove obsolete pages and run phd docs sync.";
export const withDocRule = (text: string) => text.includes(DOC_RULE) ? text : text + "\n\n" + DOC_RULE;
